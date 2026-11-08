// Shared provider governor: one token bucket for every model call in the process.
//
// Twenty subagents hitting the same provider do not get twenty independent rate
// limits; they get one, and a 429 storm makes the whole run slower. This module
// serialises model calls through a concurrency cap and an hourly token bucket,
// and turns every 429 into an incident with bounded exponential backoff and
// jitter. Retries are capped per cooldown window *across all sessions*, so a
// "retry storm" cannot happen by construction: after the cap the governor says
// `exhausted` and the caller must stop.
//
// Time is injectable (`now`) and jitter is injectable, so the backoff schedule
// is a pure, testable function instead of a wall-clock experiment.

import { appendFileSync, mkdirSync } from "node:fs"
import path from "node:path"
import { Global } from "@nocowboy/core/global"
import { resolveGovernorLimits, type GovernorLimits } from "./limits"
import { GovernorAbortError } from "./semaphore"

type ProviderLimits = Pick<
  GovernorLimits,
  | "providerConcurrency"
  | "providerPerHour"
  | "providerMaxRetries"
  | "providerBaseBackoffMs"
  | "providerMaxBackoffMs"
>

export interface ProviderIncident {
  at: number
  provider: string
  status: number
  /** The retry attempt that hit the 429 (1-based). */
  attempt: number
  waitMs: number
  message: string
  /** The retry budget or the storm window was exhausted. */
  exhausted: boolean
}

interface ProviderBackoff {
  waitMs: number
  exhausted: boolean
  incident: ProviderIncident
  /** Remaining shared cooldown for this provider, including the new backoff. */
  cooldownMs: number
}

interface ProviderQueueEntry {
  provider?: string
  waitingMs: number
}

export interface ProviderGovernorStats {
  concurrency: number
  active: number
  queued: number
  tokens: number
  capacity: number
  /** Remaining shared cooldown, 0 when calls are allowed. */
  blockedMs: number
  totalWaitMs: number
  waitedCalls: number
  incidents: number
  lastIncident: ProviderIncident | null
  queue: ProviderQueueEntry[]
}

interface ProviderPermit {
  readonly waitMs: number
  release(): void
}

export interface ProviderGovernor {
  acquire(options?: { provider?: string; signal?: AbortSignal; onQueued?: () => void }): Promise<ProviderPermit>
  noteRateLimit(input: {
    provider: string
    status?: number
    message?: string
    attempt: number
  }): ProviderBackoff
  /** Re-evaluate queued callers. The wake timer calls this; tests call it directly. */
  pump(): void
  stats(): ProviderGovernorStats
  setLimits(limits: Partial<ProviderLimits>): void
  readonly incidents: readonly ProviderIncident[]
}

interface ProviderGovernorOptions {
  limits?: Partial<ProviderLimits> & Partial<Pick<GovernorLimits, "providerConcurrency" | "providerPerHour">>
  now?: () => number
  /** Returns 0..1; the backoff factor is 0.5..1.0 so two waiters never align. */
  jitter?: () => number
  recordIncident?: (incident: ProviderIncident) => void
  /** Incidents within this window count toward the storm cap. */
  stormWindowMs?: number
}

const HOUR_MS = 3_600_000
const MAX_TIMER_MS = 2_147_483_647
const MIN_WAKE_MS = 5
const MAX_INCIDENTS_KEPT = 50

interface Waiter {
  resolve: (permit: ProviderPermit) => void
  reject: (error: unknown) => void
  queuedAt: number
  provider?: string
  signal?: AbortSignal
  onAbort?: () => void
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

export function createProviderGovernor(options: ProviderGovernorOptions = {}): ProviderGovernor {
  const resolved = resolveGovernorLimits()
  const now = options.now ?? Date.now
  const jitter = options.jitter ?? Math.random
  const stormWindowMs = options.stormWindowMs ?? 60_000
  let concurrency = Math.max(1, Math.floor(options.limits?.providerConcurrency ?? resolved.providerConcurrency))
  let capacity = Math.max(1, Math.floor(options.limits?.providerPerHour ?? resolved.providerPerHour))
  let maxRetries = Math.max(0, Math.floor(options.limits?.providerMaxRetries ?? resolved.providerMaxRetries))
  let baseBackoffMs = Math.max(1, Math.floor(options.limits?.providerBaseBackoffMs ?? resolved.providerBaseBackoffMs))
  let maxBackoffMs = Math.max(baseBackoffMs, Math.floor(options.limits?.providerMaxBackoffMs ?? resolved.providerMaxBackoffMs))

  const incidentWindow: number[] = []
  const incidents: ProviderIncident[] = []
  const queue: Waiter[] = []
  const providerBlocked = new Map<string, number>()
  let tokens = capacity
  let lastRefill = now()
  let active = 0
  let totalWaitMs = 0
  let waitedCalls = 0
  let blockedUntil = 0
  let wakeTimer: ReturnType<typeof setTimeout> | undefined

  function refill(at: number): void {
    if (at <= lastRefill) return
    const elapsed = at - lastRefill
    lastRefill = at
    tokens = Math.min(capacity, tokens + (elapsed * capacity) / HOUR_MS)
  }

  function clearWake(): void {
    if (wakeTimer === undefined) return
    clearTimeout(wakeTimer)
    wakeTimer = undefined
  }

  function scheduleWake(delayMs: number): void {
    const delay = clamp(Math.ceil(delayMs), MIN_WAKE_MS, MAX_TIMER_MS)
    if (wakeTimer !== undefined) clearTimeout(wakeTimer)
    wakeTimer = setTimeout(() => {
      wakeTimer = undefined
      drain()
    }, delay)
    // A pending admission must not keep a finished process alive.
    const timer = wakeTimer as { unref?: () => void }
    timer.unref?.()
  }

  function providerBlockedMs(provider: string | undefined, at: number): number {
    if (!provider) return 0
    const until = providerBlocked.get(provider) ?? 0
    return Math.max(0, until - at)
  }

  function grantable(waiter: Waiter, at: number): boolean {
    if (active >= concurrency) return false
    if (tokens < 1) return false
    if (at < blockedUntil) return false
    if (providerBlockedMs(waiter.provider, at) > 0) return false
    return true
  }

  function permit(waitMs: number): ProviderPermit {
    let released = false
    return {
      waitMs,
      release: () => {
        if (released) return
        released = true
        active = Math.max(0, active - 1)
        drain()
      },
    }
  }

  function nextWakeDelay(at: number): number {
    let delay = Number.POSITIVE_INFINITY
    const globalLeft = blockedUntil - at
    if (globalLeft > 0) delay = Math.min(delay, globalLeft)
    for (const waiter of queue) {
      const providerLeft = providerBlockedMs(waiter.provider, at)
      if (providerLeft > 0) delay = Math.min(delay, providerLeft)
    }
    if (tokens < 1) {
      const missing = 1 - tokens
      delay = Math.min(delay, Math.ceil((missing * HOUR_MS) / capacity))
    }
    return Number.isFinite(delay) ? delay : MIN_WAKE_MS
  }

  function detach(waiter: Waiter): void {
    if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener("abort", waiter.onAbort)
  }

  function drain(): void {
    const at = now()
    refill(at)
    let granted = true
    while (granted) {
      granted = false
      for (let index = 0; index < queue.length; index += 1) {
        const waiter = queue[index]
        if (!waiter || !grantable(waiter, at)) continue
        queue.splice(index, 1)
        detach(waiter)
        tokens = Math.max(0, tokens - 1)
        active += 1
        const waitMs = Math.max(0, at - waiter.queuedAt)
        if (waitMs > 0) {
          totalWaitMs += waitMs
          waitedCalls += 1
        }
        waiter.resolve(permit(waitMs))
        granted = true
        break
      }
    }
    if (queue.length === 0) {
      clearWake()
      return
    }
    scheduleWake(nextWakeDelay(at))
  }

  function record(incident: ProviderIncident): void {
    incidents.push(incident)
    if (incidents.length > MAX_INCIDENTS_KEPT) incidents.shift()
    try {
      options.recordIncident?.(incident)
    } catch {
      // Incident telemetry must never break the request that hit the limit.
    }
  }

  return {
    acquire: (input = {}) => {
      const { signal } = input
      if (signal?.aborted) return Promise.reject(new GovernorAbortError())
      return new Promise<ProviderPermit>((resolve, reject) => {
        const waiter: Waiter = {
          resolve,
          reject,
          queuedAt: now(),
          ...(input.provider ? { provider: input.provider } : {}),
        }
        if (signal) {
          const onAbort = () => {
            signal.removeEventListener("abort", onAbort)
            const index = queue.indexOf(waiter)
            if (index >= 0) queue.splice(index, 1)
            reject(new GovernorAbortError())
          }
          waiter.signal = signal
          waiter.onAbort = onAbort
          signal.addEventListener("abort", onAbort, { once: true })
        }
        queue.push(waiter)
        drain()
        if (queue.includes(waiter)) input.onQueued?.()
      })
    },
    noteRateLimit: (input) => {
      const at = now()
      refill(at)
      incidentWindow.push(at)
      while (incidentWindow.length > 0) {
        const first = incidentWindow[0]
        if (first !== undefined && at - first <= stormWindowMs) break
        incidentWindow.shift()
      }
      const attempt = Math.max(1, Math.floor(input.attempt))
      const base = Math.min(maxBackoffMs, baseBackoffMs * Math.pow(2, attempt - 1))
      const factor = 0.5 + clamp(jitter(), 0, 1) * 0.5
      const backoff = Math.max(1, Math.round(base * factor))
      const exhausted = attempt > maxRetries || incidentWindow.length > maxRetries
      const waitMs = exhausted ? maxBackoffMs : backoff
      const provider = input.provider
      const nextBlocked = Math.max(providerBlocked.get(provider) ?? 0, at + waitMs)
      providerBlocked.set(provider, nextBlocked)
      if (exhausted) blockedUntil = Math.max(blockedUntil, at + maxBackoffMs)
      const incident: ProviderIncident = {
        at,
        provider,
        status: input.status ?? 429,
        attempt,
        waitMs,
        message: (input.message ?? "rate limited").slice(0, 500),
        exhausted,
      }
      record(incident)
      // Re-arm the wake timer: queued callers must observe the new cooldown.
      drain()
      return {
        waitMs,
        exhausted,
        incident,
        cooldownMs: Math.max(0, nextBlocked - at),
      }
    },
    pump: () => drain(),
    stats: () => {
      const at = now()
      refill(at)
      let providerCooldown = 0
      for (const until of providerBlocked.values()) providerCooldown = Math.max(providerCooldown, until - at)
      return {
        concurrency,
        active,
        queued: queue.length,
        tokens: Math.max(0, Math.floor(tokens)),
        capacity,
        blockedMs: Math.max(0, blockedUntil - at, providerCooldown),
        totalWaitMs,
        waitedCalls,
        incidents: incidents.length,
        lastIncident: incidents.length > 0 ? incidents[incidents.length - 1] : null,
        queue: queue.map((waiter) => ({
          ...(waiter.provider ? { provider: waiter.provider } : {}),
          waitingMs: Math.max(0, at - waiter.queuedAt),
        })),
      }
    },
    setLimits: (limits) => {
      if (limits.providerConcurrency !== undefined) concurrency = Math.max(1, Math.floor(limits.providerConcurrency))
      if (limits.providerPerHour !== undefined) {
        capacity = Math.max(1, Math.floor(limits.providerPerHour))
        tokens = Math.min(capacity, tokens)
      }
      if (limits.providerMaxRetries !== undefined) maxRetries = Math.max(0, Math.floor(limits.providerMaxRetries))
      if (limits.providerBaseBackoffMs !== undefined) baseBackoffMs = Math.max(1, Math.floor(limits.providerBaseBackoffMs))
      if (limits.providerMaxBackoffMs !== undefined) {
        maxBackoffMs = Math.max(baseBackoffMs, Math.floor(limits.providerMaxBackoffMs))
      }
      drain()
    },
    incidents,
  }
}

/** Append every incident as one JSON line; a diagnostics failure is swallowed. */
export function createProviderIncidentSink(file: string): (incident: ProviderIncident) => void {
  return (incident) => {
    try {
      mkdirSync(path.dirname(file), { recursive: true })
      appendFileSync(file, `${JSON.stringify(incident)}\n`, "utf-8")
    } catch {
      // Incident persistence is diagnostic, not part of the request path.
    }
  }
}

let shared: ProviderGovernor | undefined

/** The process-wide provider governor shared by every subagent and session. */
export function sharedProviderGovernor(): ProviderGovernor {
  if (!shared) {
    const file = path.join(Global.Path.data, "logs", "provider-incidents.jsonl")
    shared = createProviderGovernor({
      limits: resolveGovernorLimits(),
      recordIncident: createProviderIncidentSink(file),
    })
  }
  return shared
}
