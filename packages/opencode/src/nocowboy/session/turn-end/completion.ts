import { Effect } from "effect"
import { Autopilot } from "@/nocowboy/session/autopilot"
import type { Goal } from "@/nocowboy/session/goal"
import { stopRun } from "./stop"
import type { TurnEndDeps } from "./types"

/**
 * Two deterministic stops, both independent of the LLM judge:
 *
 * - the roadmap is complete and audited — the run has nothing left to do;
 * - the machine frontier is empty and every remaining blocker is escalated
 *   (ADR-024). Stopping here is honest; spinning until the turn budget is not,
 *   and reporting "done" would be a lie.
 */
export function completed(deps: TurnEndDeps, goal: Goal, summary: Autopilot.RoadmapSummary, auditDue: boolean) {
  return Effect.gen(function* () {
    if (Autopilot.runShouldEnd(goal, summary, auditDue)) {
      yield* Effect.logInfo("roadmap complete and audited, stopping autopilot")
      yield* stopRun(deps)
      return true
    }
    const humanBlocked = Autopilot.humanBlockedStop(summary)
    if (!humanBlocked.stop) return false
    yield* Effect.logInfo("roadmap run paused: only escalated work remains", {
      sessionID: deps.sessionID,
      items: humanBlocked.items,
    })
    yield* stopRun(deps, {
      title: "Roadmap paused — needs a human",
      message: humanBlocked.text ?? "Only escalated items remain.",
      variant: "warning",
      duration: 15000,
    })
    return true
  })
}
