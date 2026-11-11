/**
 * Process-level memory backpressure.
 *
 * The harness launcher caps one instance at 9 GiB and SIGTERMs at 85% of that
 * (~7.6 GiB anon) so an overflow becomes a clean restart instead of a kernel
 * kill. The launcher cannot reduce retention — only this side can. The guard
 * measures the process's own cgroup `memory.stat` → `anon` (the same number the
 * launcher watches; file cache must not count) and, well before the launcher's
 * threshold, applies cheap pressure relief:
 *
 *   - collect garbage (`Bun.gc`)
 *   - report pressure to the rest of the process, which shortens the idle
 *     compaction window (see `session/prompt.ts`) so context is released sooner
 *
 * It explicitly does NOT use the kernel's `memory.high`: on this workload it
 * livelocks the process in reclaim instead of freeing anything. It never kills.
 *
 * The poll rides the existing one-minute timer in `cli/heap.ts` — a second
 * interval for the same reading is one more timer in a process that is already
 * being killed for memory.
 */
import * as Log from "@nocowboy/core/util/log"
import { Heap } from "@/cli/heap"
import { DEFAULT_CGROUP_STAT, parseAnon, readCgroupAnon, readScopeAnon } from "./memory-stat"

const log = Log.create({ service: "memory-guard" })

/** Pressure starts here. 1.6 GiB below the launcher's 85% SIGTERM threshold. */
export const DEFAULT_SOFT_LIMIT_BYTES = 6 * 1024 * 1024 * 1024

/** One relief action per minute: the poll interval, so a breach cannot loop. */
export const DEFAULT_COOLDOWN_MS = 60_000

/** Hysteresis: pressure is considered relieved only below 90% of the limit. */
const RELIEF_RATIO = 0.9

export { DEFAULT_CGROUP_STAT, parseAnon, readCgroupAnon }

export type MemorySample = {
  anonBytes: number
  source: "cgroup" | "rss"
}

export type Decision = {
  pressure: boolean
  reason: "below-limit" | "cooldown" | "pressure"
}

/**
 * Sample this process's memory.
 *
 * With an explicit `file` the reading is exactly that file (test seam). In
 * production the reading is the process's **own** harness scope: a shared
 * ancestor cgroup (the root cgroup, the terminal's app.slice) describes every
 * process around us, so its `anon` is not our pressure. Outside an isolated
 * scope — and on platforms without cgroup v2 — RSS is the only honest number.
 */
export function sampleMemory(file?: string): MemorySample {
  const anon = file === undefined ? readScopeAnon() : readCgroupAnon(file)
  if (anon !== undefined) return { anonBytes: anon, source: "cgroup" }
  return { anonBytes: process.memoryUsage().rss, source: "rss" }
}

export function evaluate(input: {
  sample: MemorySample
  now: number
  softLimitBytes?: number
  cooldownMs?: number
  lastPressureAt?: number
}): Decision {
  const limit = input.softLimitBytes ?? DEFAULT_SOFT_LIMIT_BYTES
  if (input.sample.anonBytes < limit) return { pressure: false, reason: "below-limit" }
  const cooldown = input.cooldownMs ?? DEFAULT_COOLDOWN_MS
  if (input.lastPressureAt !== undefined && input.now - input.lastPressureAt < cooldown) {
    return { pressure: false, reason: "cooldown" }
  }
  return { pressure: true, reason: "pressure" }
}

let lastPressureAt: number | undefined
let pressureActive = false

export type PressureListener = (sample: MemorySample) => void

/**
 * Listeners that free process memory when pressure is reported.
 *
 * The guard only knows the process's own anon figure; it does not know which
 * in-memory store holds the bytes. Subscribers are the owners of those stores
 * (the TUI part store, the web timeline) and each one drops what it can restore
 * from the server. Registration is process-wide, not per instance: one process
 * is one scope, and the launcher kills the scope, not a session.
 */
const pressureListeners = new Set<PressureListener>()

/**
 * Registers a pressure listener. Returns the unsubscribe function.
 *
 * A throwing listener must not take down the guard or starve the listeners
 * registered after it, so each call is isolated and logged.
 */
export function subscribePressure(listener: PressureListener): () => void {
  pressureListeners.add(listener)
  return () => {
    pressureListeners.delete(listener)
  }
}

function broadcastPressure(sample: MemorySample) {
  if (pressureListeners.size === 0) return
  for (const listener of [...pressureListeners]) {
    try {
      listener(sample)
    } catch (error) {
      log.warn("pressure listener failed", {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

/** True between the first pressure decision and relief. Read by the prompt loop. */
export function underPressure(): boolean {
  return pressureActive
}

/** Test seam: forgets the cooldown, the pressure flag and every listener. */
export function reset() {
  lastPressureAt = undefined
  pressureActive = false
  pressureListeners.clear()
}

/** Number of registered pressure listeners. Used by the no-polling regression test. */
export function listenerCount(): number {
  return pressureListeners.size
}

function collect() {
  if (typeof Bun === "undefined" || typeof Bun.gc !== "function") return
  Bun.gc(true)
}

/**
 * One pressure observation, at the checkpoint that is about to allocate.
 *
 * ADR-013: there is no background watcher. A unit of work that is about to
 * start (an LLM step, a subagent, indexing) samples here and waits if the
 * process is over budget. `start()` remains for callers that explicitly opt
 * into periodic observation; the TUI worker and the server no longer do.
 */
export function checkNow(input: {
  sample?: () => MemorySample
  now?: () => number
  softLimitBytes?: number
  onPressure?: (sample: MemorySample) => void
  collectGarbage?: () => void
} = {}): Decision {
  const reading = (input.sample ?? sampleMemory)()
  const at = (input.now ?? Date.now)()
  const decision = evaluate({
    sample: reading,
    now: at,
    softLimitBytes: input.softLimitBytes,
    lastPressureAt,
  })
  if (decision.reason === "pressure") {
    lastPressureAt = at
    pressureActive = true
    log.warn("memory pressure", { anonBytes: reading.anonBytes, source: reading.source })
    ;(input.collectGarbage ?? collect)()
    input.onPressure?.(reading)
    broadcastPressure(reading)
    return decision
  }
  if (pressureActive && reading.anonBytes < (input.softLimitBytes ?? DEFAULT_SOFT_LIMIT_BYTES) * RELIEF_RATIO) {
    pressureActive = false
    log.info("memory pressure relieved", { anonBytes: reading.anonBytes, source: reading.source })
  }
  return decision
}

/**
 * Starts periodic observation on the shared heap timer. Returns the
 * unsubscribe function. `subscribe`, `sample` and `now` are injectable so the
 * policy can be tested without a real cgroup and without waiting a minute.
 *
 * Not started by the TUI worker or the server since ADR-013 — they sample at
 * checkpoints instead. Kept for explicit opt-in callers and tests.
 */
export function start(
  options: {
    softLimitBytes?: number
    cooldownMs?: number
    sample?: () => MemorySample
    now?: () => number
    subscribe?: (tick: () => void) => () => void
    onPressure?: (sample: MemorySample) => void
    onRelief?: (sample: MemorySample) => void
    collectGarbage?: () => void
  } = {},
): () => void {
  const sample = options.sample ?? (() => sampleMemory())
  const now = options.now ?? (() => Date.now())
  const subscribe = options.subscribe ?? ((tick: () => void) => Heap.subscribe(tick))
  const collectGarbage = options.collectGarbage ?? collect

  return subscribe(() => {
    const reading = sample()
    const decision = evaluate({
      sample: reading,
      now: now(),
      softLimitBytes: options.softLimitBytes,
      cooldownMs: options.cooldownMs,
      lastPressureAt,
    })
    if (decision.reason === "pressure") {
      lastPressureAt = now()
      pressureActive = true
      log.warn("memory pressure", { anonBytes: reading.anonBytes, source: reading.source })
      collectGarbage()
      options.onPressure?.(reading)
      broadcastPressure(reading)
      return
    }
    if (pressureActive && reading.anonBytes < (options.softLimitBytes ?? DEFAULT_SOFT_LIMIT_BYTES) * RELIEF_RATIO) {
      pressureActive = false
      log.info("memory pressure relieved", { anonBytes: reading.anonBytes, source: reading.source })
      options.onRelief?.(reading)
    }
  })
}

/** Namespace handle for the call sites that prefer `MemoryGuard.start()`. */
export const MemoryGuard = {
  start,
  reset,
  checkNow,
  listenerCount,
  underPressure,
  subscribePressure,
  sampleMemory,
  evaluate,
  parseAnon,
}
