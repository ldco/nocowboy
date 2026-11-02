/**
 * Per-session cost governance.
 *
 * The session row already tracks cumulative cost and tokens, so a budget can be
 * enforced without extra bookkeeping: before a turn starts, compare what the
 * session has spent against the configured caps and either warn, swap in a
 * cheaper model, or refuse to continue.
 *
 * Everything is configuration-driven (`budget` in the config).
 */

import { Schema } from "effect"
import * as os from "node:os"
import { NamedError } from "@nocowboy/core/util/error"
import * as Log from "@nocowboy/core/util/log"
import { sampleRssMb } from "./session-metrics"

export interface BudgetConfig {
  /** Hard cap on the session's cumulative spend, in USD. */
  max_cost_usd?: number
  /** Hard cap on the session's cumulative tokens (input + output). */
  max_tokens?: number
  /** Warn once this percent of a cap is used. Default 80. */
  warn_at_percent?: number
  /**
   * Hard ceiling on the process RSS (resident set size), in MiB. Applies to the
   * whole NoCowboy process, which is the instance: one TUI worker, or the shared
   * server that hosts several project sessions. Defaults to the formula in
   * `defaultMaxRssMb()`.
   */
  max_rss_mb?: number
  /** What to do once a cap is reached. Default "abort". */
  on_exceed?: "abort" | "downgrade"
  /** `provider/model` to switch to when `on_exceed` is "downgrade". */
  downgrade_model?: string
}

export type BudgetStatus = "ok" | "warn" | "exceeded"
export type BudgetKind = "cost" | "tokens"

export interface BudgetEvaluation {
  status: BudgetStatus
  /** Which cap is closest to (or past) its limit. */
  kind?: BudgetKind
  spent: number
  limit: number
  /** Used percent of the tightest cap. */
  percent: number
}

const EMPTY: BudgetEvaluation = { status: "ok", spent: 0, limit: 0, percent: 0 }

/**
 * Evaluate the tightest applicable cap. A budget with no usable limits is inert.
 */
export function evaluateBudget(input: {
  costUsd: number
  tokens: number
  budget?: BudgetConfig
}): BudgetEvaluation {
  const budget = input.budget
  if (!budget) return EMPTY

  const checks: Array<{ kind: BudgetKind; spent: number; limit: number }> = []
  if (budget.max_cost_usd !== undefined && budget.max_cost_usd > 0) {
    checks.push({ kind: "cost", spent: input.costUsd, limit: budget.max_cost_usd })
  }
  if (budget.max_tokens !== undefined && budget.max_tokens > 0) {
    checks.push({ kind: "tokens", spent: input.tokens, limit: budget.max_tokens })
  }
  if (checks.length === 0) return EMPTY

  const warnAt = budget.warn_at_percent ?? 80
  const percentOf = (c: (typeof checks)[number]) => (c.spent / c.limit) * 100

  let worst = checks[0]!
  let worstPercent = percentOf(worst)
  for (const check of checks) {
    const percent = percentOf(check)
    if (percent > worstPercent) {
      worst = check
      worstPercent = percent
    }
  }

  const status: BudgetStatus = worstPercent >= 100 ? "exceeded" : worstPercent >= warnAt ? "warn" : "ok"
  return { status, kind: worst.kind, spent: worst.spent, limit: worst.limit, percent: worstPercent }
}

export type BudgetDecision = "allow" | "warn" | "downgrade" | "abort"

/** Map an evaluation plus the configured policy to the action to take. */
export function decideBudget(evaluation: BudgetEvaluation, budget?: BudgetConfig): BudgetDecision {
  if (evaluation.status === "ok") return "allow"
  if (evaluation.status === "warn") return "warn"
  if (budget?.on_exceed === "downgrade" && budget.downgrade_model) return "downgrade"
  return "abort"
}

export const BudgetExceededError = NamedError.create("BudgetExceededError", {
  message: Schema.String,
  kind: Schema.String,
  spent: Schema.Finite,
  limit: Schema.Finite,
})

/** Human-readable explanation used in the error and in warnings. */
export function describeBudget(evaluation: BudgetEvaluation, budget?: BudgetConfig): string {
  const unit = evaluation.kind === "cost" ? "USD" : "tokens"
  const limit = evaluation.kind === "cost" ? evaluation.limit.toFixed(2) : String(Math.round(evaluation.limit))
  const spent = evaluation.kind === "cost" ? evaluation.spent.toFixed(2) : String(Math.round(evaluation.spent))
  const where = budget?.downgrade_model ? ` Set a smaller model, raise the cap, or start a new session.` : ` Raise the cap or start a new session.`
  return `Session budget exceeded: ${spent} of ${limit} ${unit} used (${Math.round(evaluation.percent)}%).${where}`
}

// ---------------------------------------------------------------------------
// Memory budget (RSS ceiling)
//
// Cost budget answers "may this turn spend more money?"; the memory budget
// answers "may this process keep holding this much RAM?". A laptop freezes when
// several NoCowboy processes each grow without a ceiling, so every process gets
// one deterministic RSS cap:
//
//   1. under the warn threshold  -> do nothing;
//   2. at the warn threshold     -> drop idle caches/buffers, warn once;
//   3. at/above the ceiling      -> drop caches, force a GC, and if RSS is still
//                                    over the cap, refuse to start another
//                                    heavy subsystem (indexing, a new MCP proxy)
//                                    until RSS falls back under the limit.
//
// The policy never throws and never kills the session: refusing to grow is
// always safer than an OOM kill that takes every session on the laptop with it.
// ---------------------------------------------------------------------------

const memoryLog = Log.create({ service: "memory-budget" })

/** Lower bound for the derived default, so small machines still boot. */
export const MIN_DEFAULT_RSS_MB = 512
/** Upper bound for the derived default: one process should not claim a laptop. */
export const MAX_DEFAULT_RSS_MB = 2048
export const DEFAULT_MEMORY_WARN_PERCENT = 80
export const DEFAULT_MEMORY_CHECK_MS = 15_000
/** Relief runs at most once per cooldown while merely warned or exceeded. */
export const DEFAULT_RELIEF_COOLDOWN_MS = 30_000

/**
 * Default ceiling: one sixteenth of physical RAM, clamped to
 * [512 MiB, 2048 MiB]. 8 GiB -> 512, 16 GiB -> 1024, 32 GiB -> 2048.
 *
 * Rationale: a shared server hosting several sessions is the only process that
 * should approach this number; attached TUIs are small. The divisor keeps the
 * default conservative on 8 GiB machines where the freeze was observed.
 */
export function defaultMaxRssMb(totalMb = os.totalmem() / (1024 * 1024)): number {
  if (!Number.isFinite(totalMb) || totalMb <= 0) return 1024
  return Math.min(MAX_DEFAULT_RSS_MB, Math.max(MIN_DEFAULT_RSS_MB, Math.round(totalMb / 16)))
}

/** Resolve the effective ceiling: explicit config > env override > default. */
export function memoryLimitMb(config?: BudgetConfig): number {
  if (config?.max_rss_mb !== undefined && config.max_rss_mb > 0) return config.max_rss_mb
  const env = Number(process.env.NOCOWBOY_MAX_RSS_MB)
  if (Number.isFinite(env) && env > 0) return env
  return defaultMaxRssMb()
}

export type MemoryStatus = "ok" | "warn" | "exceeded"

export interface MemoryEvaluation {
  status: MemoryStatus
  /** Sampled RSS in MiB. */
  rssMb: number
  /** Effective ceiling in MiB. */
  limitMb: number
  /** RSS as a percent of the ceiling. */
  percent: number
}

export function evaluateMemory(rssMb: number, config?: BudgetConfig): MemoryEvaluation {
  const limitMb = memoryLimitMb(config)
  const percent = limitMb > 0 ? (Math.max(0, rssMb) / limitMb) * 100 : 0
  const warnAt = config?.warn_at_percent ?? DEFAULT_MEMORY_WARN_PERCENT
  const status: MemoryStatus = percent >= 100 ? "exceeded" : percent >= warnAt ? "warn" : "ok"
  return { status, rssMb, limitMb, percent }
}

export function describeMemory(evaluation: MemoryEvaluation): string {
  const unit = "MiB"
  return `${evaluation.rssMb} of ${evaluation.limitMb} ${unit} used (${Math.round(evaluation.percent)}%)`
}

export type MemoryRelief = {
  /** Stable identity; registering the same source twice replaces the hook. */
  source: string
  run: () => unknown | Promise<unknown>
}

export interface MemoryBudgetOptions {
  /** Test seam: sample RSS in MiB. Defaults to the process RSS. */
  rssMb?: () => number
  /** Test seam: clock in epoch ms. */
  now?: () => number
  /** Test seam: forced collection. */
  gc?: () => void
  /** How often the monitor samples. Default 15s. */
  intervalMs?: number
  warn?: (message: string) => void
  info?: (message: string) => void
}

export interface MemoryGuardResult {
  ok: boolean
  evaluation: MemoryEvaluation
  reason?: string
}

export interface MemoryBudgetController {
  configure(config?: BudgetConfig): void
  check(): Promise<MemoryEvaluation>
  guardHeavy(source: string): MemoryGuardResult
  registerRelief(source: string, run: MemoryRelief["run"]): () => void
  state(): { evaluation: MemoryEvaluation; blocked: boolean; lastReliefAt?: number }
  start(): void
  dispose(): void
}

function forceGc(): void {
  const bun = (globalThis as { Bun?: { gc?: (force?: boolean) => void } }).Bun
  if (typeof bun?.gc === "function") {
    bun.gc(true)
    return
  }
  const gc = (globalThis as { gc?: () => void }).gc
  if (typeof gc === "function") gc()
}

/**
 * A small state machine with injectable RSS/clock/GC so the surrender policy is
 * testable without allocating gigabytes. The real singleton uses the process.
 */
export function createMemoryBudget(options: MemoryBudgetOptions = {}): MemoryBudgetController {
  const rssMb = options.rssMb ?? sampleRssMb
  const now = options.now ?? Date.now
  const gc = options.gc ?? forceGc
  const warn = options.warn ?? ((message: string) => memoryLog.warn(message))
  const info = options.info ?? ((message: string) => memoryLog.info(message))
  const intervalMs = options.intervalMs ?? DEFAULT_MEMORY_CHECK_MS
  const reliefCooldownMs = DEFAULT_RELIEF_COOLDOWN_MS

  let config: BudgetConfig | undefined
  let blocked = false
  let lastReliefAt: number | undefined
  let lastStatus: MemoryStatus | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  const reliefs = new Map<string, MemoryRelief["run"]>()
  let evaluation = evaluateMemory(rssMb(), config)

  const relieve = async (source: string) => {
    lastReliefAt = now()
    // Registration order is deterministic; new hooks append after indexing.
    for (const [name, run] of reliefs) {
      try {
        await run()
      } catch (error) {
        memoryLog.warn("memory relief hook failed", { source: name, trigger: source, error: String(error) })
      }
    }
  }

  const check = async (): Promise<MemoryEvaluation> => {
    const before = evaluateMemory(rssMb(), config)
    evaluation = before

    if (before.status === "ok") {
      if (blocked) info(`Memory budget recovered: ${describeMemory(before)}; heavy subsystems allowed again.`)
      blocked = false
      lastStatus = "ok"
      return before
    }

    const cooled = lastReliefAt === undefined || now() - lastReliefAt >= reliefCooldownMs
    const firstExceeded = before.status === "exceeded" && lastStatus !== "exceeded"
    if (cooled || firstExceeded) {
      if (before.status === "warn" && lastStatus !== "warn") {
        warn(`Memory budget warning: ${describeMemory(before)}; dropping idle caches and buffers.`)
      }
      await relieve(before.status)
      gc()
    }

    const after = evaluateMemory(rssMb(), config)
    evaluation = after

    if (after.status === "exceeded") {
      blocked = true
      if (lastStatus !== "exceeded") {
        warn(
          `Memory budget exceeded: ${describeMemory(after)}. Idle caches were released, but RSS is still over the ` +
            `ceiling; refusing to start new heavy subsystems (indexing, MCP proxies) until it falls back under the limit. ` +
            `Lower the session count, or raise budget.max_rss_mb deliberately.`,
        )
      }
    } else {
      if (blocked) info(`Memory budget back under the ceiling after relief: ${describeMemory(after)}.`)
      blocked = false
    }
    lastStatus = after.status
    return after
  }

  const guardHeavy = (source: string): MemoryGuardResult => {
    const live = evaluateMemory(rssMb(), config)
    evaluation = live
    if (live.status !== "exceeded") {
      blocked = false
      return { ok: true, evaluation: live }
    }
    blocked = true
    return {
      ok: false,
      evaluation: live,
      reason:
        `Memory budget exceeded (${describeMemory(live)}): refusing to start ${source}. ` +
        `Idle caches are already released; close a session or raise budget.max_rss_mb.`,
    }
  }

  return {
    configure(next) {
      config = next
      evaluation = evaluateMemory(rssMb(), config)
      blocked = evaluation.status === "exceeded"
      // Status is re-announced by the next check; configure is not an event.
      lastStatus = undefined
    },
    check,
    guardHeavy,
    registerRelief(source, run) {
      reliefs.set(source, run)
      return () => {
        if (reliefs.get(source) === run) reliefs.delete(source)
      }
    },
    state() {
      return { evaluation, blocked, lastReliefAt }
    },
    start() {
      if (timer) return
      void check()
      timer = setInterval(() => {
        void check()
      }, intervalMs)
      // A monitor must never keep a short-lived CLI process alive.
      ;(timer as { unref?: () => void }).unref?.()
    },
    dispose() {
      if (timer) clearInterval(timer)
      timer = undefined
      reliefs.clear()
    },
  }
}

let shared: MemoryBudgetController | undefined

/** The process-wide controller. Created lazily so tests can use the factory. */
export function memoryBudget(): MemoryBudgetController {
  shared ??= createMemoryBudget()
  return shared
}

/**
 * Start (or update) the process-wide monitor. Called by the server and the TUI
 * worker. Idempotent: a second listener only updates the ceiling.
 */
export function startMemoryBudget(config?: BudgetConfig): MemoryBudgetController {
  const controller = memoryBudget()
  if (config) controller.configure(config)
  controller.start()
  return controller
}

export function stopMemoryBudget(): void {
  shared?.dispose()
  shared = undefined
}

export function configureMemoryBudget(config?: BudgetConfig): void {
  memoryBudget().configure(config)
}

export function registerMemoryRelief(source: string, run: MemoryRelief["run"]): () => void {
  return memoryBudget().registerRelief(source, run)
}

export function guardHeavySubsystem(source: string): MemoryGuardResult {
  return memoryBudget().guardHeavy(source)
}

export function memoryBudgetState() {
  return memoryBudget().state()
}

/**
 * Global config only: a shared server hosts projects with different local
 * configs, so the process-level cap is a machine-level decision. Failures are
 * non-fatal — the derived default still applies.
 */
export async function loadMemoryBudgetConfig(): Promise<BudgetConfig | undefined> {
  try {
    const [{ AppRuntime }, { Config }] = await Promise.all([import("@/effect/app-runtime"), import("@/config/config")])
    const info = await AppRuntime.runPromise(Config.Service.use((service) => service.getGlobal()))
    return info.budget
      ? { max_rss_mb: info.budget.max_rss_mb, warn_at_percent: info.budget.warn_at_percent }
      : undefined
  } catch (error) {
    memoryLog.debug("could not load global memory budget config", { error: String(error) })
    return undefined
  }
}

export { sampleRssMb }

export const MemoryBudget = {
  start: startMemoryBudget,
  stop: stopMemoryBudget,
  configure: configureMemoryBudget,
  registerRelief: registerMemoryRelief,
  guardHeavy: guardHeavySubsystem,
  state: memoryBudgetState,
  loadConfig: loadMemoryBudgetConfig,
  evaluate: evaluateMemory,
  defaultMaxRssMb,
  describe: describeMemory,
  sampleRssMb,
}
