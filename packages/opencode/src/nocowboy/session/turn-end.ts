import { Effect } from "effect"
import { readOpenEscalations } from "@/nocowboy/session/open-escalations"
import type { Goal } from "@/nocowboy/session/goal"
import { prepareBatch } from "./turn-end/batch"
import { completed } from "./turn-end/completion"
import { injectContinuation, shouldContinue } from "./turn-end/continuation"
import { judgeGoal } from "./turn-end/judge"
import { liveness } from "./turn-end/liveness"
import { preflight } from "./turn-end/preflight"
import type { TurnEndDeps, TurnEndOutcome, TurnEndState, TurnEndTrigger } from "./turn-end/types"

export type { TurnEndDeps, TurnEndOutcome, TurnEndState, TurnEndTrigger } from "./turn-end/types"

/**
 * The turn-end stage: once the model has stopped, decide whether the run
 * continues or stops, and inject the continuation when it does.
 *
 * A tool-call step is mid-turn, not a turn boundary — the caller passes `goal`
 * only for a real stop, so judging there cannot inflate the turn counter or
 * stop a run mid-ReAct. Every stopping path releases the lease and clears the
 * goal; every `continue` leaves the run exactly as it found it.
 */
export const runTurnEnd = Effect.fn("SessionPrompt.turnEnd")(function* (
  deps: TurnEndDeps,
  state: TurnEndState,
  trigger: TurnEndTrigger,
  goal: Goal,
) {
  const pre = yield* preflight(deps, goal)
  // A stale harness build: the lifecycle tools refuse mutations, so injecting
  // continuations would only burn tokens in a stop/inject loop.
  if (pre.kind === "halt") return { action: "continue" } as const
  if (pre.kind === "blocked") return { action: "break", reason: "roadmap-blocked" } as const
  if (yield* completed(deps, goal, pre.summary, pre.auditDue)) return { action: "break", reason: "stopped" } as const
  const verdict = yield* judgeGoal(deps, goal, pre.summary, state.progress)
  if (verdict.stopped) return { action: "break", reason: "stopped" } as const
  const live = yield* liveness(deps, goal, pre.summary, state)
  if (live.stopped) return { action: "break", reason: "stopped" } as const
  // ADR-015 stop-gate: read the open escalations once per boundary and let a
  // blocking P0 halt the continuation.
  const escalations = yield* Effect.promise(() => readOpenEscalations(deps.directory))
  if (
    !shouldContinue(deps, state, {
      trigger,
      stall: live.stall,
      escalations,
      judgeReady: verdict.judgeReady,
      max: goal.maxTurns,
      hasFeatures: pre.summary.hasFeatures,
      auto: goal.auto,
      roadmap: goal.roadmap === true,
    })
  ) {
    return { action: "continue" } as const
  }
  state.autoContinues++
  const batch = yield* prepareBatch(deps, goal, {
    summary: pre.summary,
    inProgress: live.inProgress,
    auditDue: pre.auditDue,
  })
  yield* injectContinuation(
    deps,
    state,
    { goal, batch, audit: pre.audit, auditDue: pre.auditDue, judgeReady: verdict.judgeReady, escalations },
    live.stall.action === "escalate",
  )
  return { action: "continue" } as const
})
