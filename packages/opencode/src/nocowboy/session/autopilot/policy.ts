import { AUTO_CONTINUE_MAX } from "./limits"
import { type Goal } from "../goal"

/**
 * Durable metrics run id for the active roadmap goal.
 *
 * New goals carry a generated `runId`; a goal persisted before this feature
 * falls back to a deterministic id derived from its creation time, so a
 * restart still writes into one run instead of starting a fresh bucket.
 */
export function metricsRunId(goal: Goal | undefined): string | undefined {
  if (!goal?.roadmap) return undefined
  return goal.runId ?? `run-legacy-${goal.createdAt}`
}

/**
 * Deterministic stop for an autonomous run whose process is stale.
 *
 * The lifecycle tools already refuse to mutate when the executable on disk has
 * been replaced, but a model can work around a refused tool with raw `git` or
 * a hand-edited roadmap. The stop therefore has to be harness-level: the
 * moment the running binary no longer matches the disk, no further autonomous
 * step is allowed. This is a pure predicate so the rule is testable without a
 * filesystem.
 */
// Process-local stale latch. Pausing the persisted goal would force the human
// to re-arm the run after every restart; instead a stale process stops its own
// turns, and the goal (still auto:true on disk) resumes in the fresh process.
export const staleHalted = new Set<string>()

export function markStaleHalt(sessionID: string): void {
  staleHalted.add(sessionID)
}

export function isStaleHalted(sessionID: string): boolean {
  return staleHalted.has(sessionID)
}

export function clearStaleHalt(sessionID: string): void {
  staleHalted.delete(sessionID)
}

export function staleBuildStop(input: { stale: string | undefined; auto: boolean }): { stop: boolean; text?: string } {
  if (!input.auto || !input.stale) return { stop: false }
  return {
    stop: true,
    text: [
      input.stale,
      "",
      "Roadmap/autopilot run paused: the state machine that would merge and audit stages is stale. Nothing was changed by this stop.",
      "Restart the harness (and the TUI attached to it), then resume the run. Do not merge with raw git or edit docs/roadmap.json by hand.",
    ].join("\n"),
  }
}

/**
 * Whether the loop should inject a continuation for the active goal.
 *
 * The goal has already been judged at this point (met / impossible / budget
 * exhausted return "break" before we get here), so this only decides the
 * plain case: the model stopped on its own, autopilot is on, we are under the
 * per-turn cap, and nothing newer is already queued.
 */
export function shouldContinue(input: {
  auto: boolean
  /** The model finished its turn (finish reason is not "tool-calls"/"unknown"). */
  stopped: boolean
  /** The processor returned "stop" (blocked or errored) — do not override that. */
  blocked: boolean
  continues: number
  max?: number
  followupPending: boolean
  /**
   * A routed handoff chain owns this turn. The chain is its own driver: a
   * routed turn already continues the session under the target agent, so an
   * autopilot continuation would be a SECOND driver for the same work and
   * re-inject the goal condition the chain was handed. That is the
   * 2026-11-10 loop: a goal kept re-sending a task a routed turn was already
   * executing.
   */
  handoffActive?: boolean
  /**
   * An open escalation routed to the human with `blocking: true` (P0). The
   * loop must not spin another step while nobody has decided: the escalation
   * is a recorded blocker, and continuing costs tokens on work that may be
   * invalidated by the answer (ADR-015 §3).
   */
  blockingEscalation?: boolean
}): boolean {
  const max = input.max ?? AUTO_CONTINUE_MAX
  if (!input.auto) return false
  if (!input.stopped) return false
  if (input.blocked) return false
  if (input.blockingEscalation) return false
  if (input.followupPending) return false
  if (input.handoffActive) return false
  return input.continues < max
}
