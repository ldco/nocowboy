/**
 * Memory admission for a unit of work (an LLM step, a subagent, a batch).
 *
 * The no-kill policy (ADR-013) says: when the process is over its budget, do
 * not kill it and do not start more work — wait, relieve, re-check. This module
 * is that wait. It is the replacement for a global pressure watcher: the check
 * happens at the checkpoint where the allocation would occur, so nothing polls
 * a clock in the background.
 *
 * `awaitAdmission` never throws and never cancels the turn. It returns `ok:
 * false` only when the wait outlived `limitMs`. The default is bounded
 * (`DEFAULT_ADMISSION_WAIT_MS`); `limitMs <= 0` opts into an unbounded wait
 * explicitly, which a caller should do only when it can guarantee memory
 * recovers.
 */
import { Duration, Effect } from "effect"
import * as Log from "@nocowboy/core/util/log"
import {
  guardHeavySubsystem,
  relieveMemoryNow,
  type MemoryGuardResult,
} from "../budget"

const log = Log.create({ service: "memory-admission" })

/**
 * Bounded wait by default (review finding 2).
 *
 * An unbounded wait looks safe and is not: if memory never recovers — and a
 * leak is exactly the reason the process is under pressure — the LLM step waits
 * forever and the agent looks stopped. That is the symptom this whole change
 * set out to remove. After this window the caller escalates to a graceful
 * restart, which keeps the session and costs a few seconds instead of a frozen
 * turn.
 */
export const DEFAULT_ADMISSION_WAIT_MS = 10 * 60_000
/** First retry delay; doubles per attempt, capped at 30 s. */
export const BASE_BACKOFF_MS = 1_000
export const MAX_BACKOFF_MS = 30_000
/** Do not repeat the user-visible notice more often than this. */
export const NOTICE_EVERY_MS = 30_000

/** Exponential backoff for the n-th failed admission (0-based), capped. */
export function backoffMs(attempt: number): number {
  if (attempt < 0) return BASE_BACKOFF_MS
  const raw = BASE_BACKOFF_MS * 2 ** Math.min(attempt, 6)
  return Math.min(raw, MAX_BACKOFF_MS)
}

/** True when a bounded wait has run out. An unbounded wait (limit <= 0) never does. */
export function waitExhausted(input: { elapsedMs: number; limitMs: number }): boolean {
  if (input.limitMs <= 0) return false
  return input.elapsedMs >= input.limitMs
}

export interface AdmissionResult {
  ok: boolean
  /** How many times the budget was sampled (1 = admitted on the first try). */
  checks: number
  /** Total time spent waiting, in ms. */
  waitedMs: number
  /** Last refusal, present when `ok` is false. */
  refusal?: MemoryGuardResult
}

export interface AdmissionInput {
  /** What is being admitted, used in the refusal text and the log. */
  source: string
  /** Next action appended to a refusal. */
  hint?: string
  /** Bounded wait. Omitted uses `DEFAULT_ADMISSION_WAIT_MS`; `0` waits forever. */
  limitMs?: number
  /** Test seam: budget probe. Defaults to the process-wide guard. */
  check?: () => MemoryGuardResult
  /** Test seam: relief action. Defaults to the process-wide relief. */
  relieve?: () => Promise<unknown>
  /** Test seam: clock. */
  now?: () => number
  /** Test seam: sleeper. */
  sleep?: (ms: number) => Effect.Effect<void>
  /** Called when the wait starts and then at most every `noticeEveryMs`. */
  notify?: (input: { refusal: MemoryGuardResult; waitedMs: number }) => Effect.Effect<void>
  /** Test seam: notice throttle. */
  noticeEveryMs?: number
}

export function awaitAdmission(input: AdmissionInput): Effect.Effect<AdmissionResult> {
  return Effect.gen(function* () {
    const check = input.check ?? (() => guardHeavySubsystem(input.source, { hint: input.hint }))
    const relieve = input.relieve ?? (() => relieveMemoryNow())
    const now = input.now ?? Date.now
    const sleep = input.sleep ?? ((ms: number) => Effect.sleep(Duration.millis(ms)))
    const noticeEvery = input.noticeEveryMs ?? NOTICE_EVERY_MS
    const limitMs = input.limitMs ?? DEFAULT_ADMISSION_WAIT_MS

    const started = now()
    let checks = 0
    let attempt = 0
    let noticedAt: number | undefined

    for (;;) {
      const decision = check()
      checks++
      if (decision.ok) return { ok: true, checks, waitedMs: now() - started }

      const elapsed = now() - started
      if (waitExhausted({ elapsedMs: elapsed, limitMs })) {
        return { ok: false, checks, waitedMs: elapsed, refusal: decision }
      }

      const shouldNotify = noticedAt === undefined || now() - noticedAt >= noticeEvery
      if (shouldNotify) {
        noticedAt = now()
        log.warn("waiting for memory admission", {
          source: input.source,
          rssMb: decision.evaluation.rssMb,
          limitMb: decision.evaluation.limitMb,
          percent: Math.round(decision.evaluation.percent),
          waitedMs: elapsed,
          bounded: limitMs > 0,
        })
        if (input.notify) yield* input.notify({ refusal: decision, waitedMs: elapsed })
      }

      yield* Effect.promise(() => Promise.resolve(relieve()).then(() => undefined)).pipe(
        Effect.catchCause(() => Effect.void),
      )

      const delay = backoffMs(attempt++)
      const remaining = limitMs > 0 ? Math.max(0, limitMs - (now() - started)) : delay
      yield* sleep(limitMs > 0 ? Math.min(delay, remaining) : delay)
    }
  })
}

/**
 * Escalate a stalled admission into a graceful restart (review finding 2/3).
 *
 * The supervisor restarts the product on a non-zero exit, and the SIGTERM
 * handler installed by the CLI flushes the session first. `kill` is injectable
 * so a test never signals the test runner.
 */
export function requestRestart(
  reason: string,
  kill: (signal: NodeJS.Signals) => void = (signal) => process.kill(process.pid, signal),
): void {
  log.warn("memory admission exhausted: requesting a graceful restart", { reason })
  try {
    kill("SIGTERM")
  } catch (error) {
    log.warn("could not request a restart", { error: error instanceof Error ? error.message : String(error) })
  }
}

/** Namespace handle for call sites that prefer `MemoryAdmission.await()`. */
export const MemoryAdmission = {
  await: awaitAdmission,
  backoffMs,
  waitExhausted,
  requestRestart,
  DEFAULT_ADMISSION_WAIT_MS,
}
