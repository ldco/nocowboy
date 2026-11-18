import { Effect } from "effect"
import { PartID } from "@/session/schema"
import { NoCowboySession } from "@/nocowboy/session"
import { GoalService, isRestoredFromPreviousRun, restoredGoalNotice, type Goal } from "@/nocowboy/session/goal"
import { Autopilot } from "@/nocowboy/session/autopilot"
import { formatRoadmapHealth, readRoadmapHealth } from "@/nocowboy/roadmap/health"
import * as RoadmapAudit from "@/nocowboy/roadmap/audit"
import type { SessionID } from "@/session/schema"

import type { TurnEndDeps } from "./types"

/** Process start, used to tell a goal restored from disk from one armed now. */
export const PROCESS_STARTED_AT = Date.now() - Math.round(process.uptime() * 1000)

const restoredGoalNotified = new Set<SessionID>()

export type Preflight =
  /** A stale harness process must not inject the next turn. */
  | { kind: "halt" }
  /** The roadmap is broken: the run is paused and the errors are shown. */
  | { kind: "blocked" }
  | { kind: "ok"; summary: Autopilot.RoadmapSummary; auditDue: boolean; audit: string }

/**
 * Everything that must be decided before completion can be judged: whether the
 * process may keep going at all, whether the roadmap is healthy, and whether a
 * completion audit is due. The audit runs BEFORE the completion decision, so a
 * run cannot end while its last merge is still unaudited.
 */
export function preflight(deps: TurnEndDeps, goal: Goal): Effect.Effect<Preflight> {
  return Effect.gen(function* () {
    if (Autopilot.isStaleHalted(deps.sessionID)) {
      yield* deps.warn("autopilot continuation suppressed: stale harness build", {})
      return { kind: "halt" } as const
    }
    if (isRestoredFromPreviousRun(goal, PROCESS_STARTED_AT) && !restoredGoalNotified.has(deps.sessionID)) {
      restoredGoalNotified.add(deps.sessionID)
      yield* deps.sessions.updatePart({
        id: PartID.ascending(),
        messageID: deps.message.id,
        sessionID: deps.sessionID,
        type: "text",
        text: restoredGoalNotice(goal),
        ignored: true,
      })
    }
    // Deterministic roadmap signal. The default autopilot scope is the whole
    // roadmap, so its completion is decided from docs/roadmap.json — the LLM
    // judge only sees the transcript and can false-positive "met" while later
    // items are still pending (the R01 → R02 stop).
    const root = roadmapRoot(deps)
    let summary = yield* Effect.promise(() => Autopilot.readRoadmap(root))
    // A live run must not keep implementing a plan the human has to repair. A
    // broken roadmap (dependency cycle, unknown status, duplicate/colliding id,
    // malformed verify) is not a soft warning: pause the run and show the exact
    // errors instead of working the wrong item. The command gate does the same
    // before arming.
    if (goal.roadmap) {
      const health = readRoadmapHealth(root)
      if (!health.ok) {
        const paused = GoalService.setAuto(deps.sessionID, false)
        yield* deps.releaseRunLease
        yield* deps.bus.publish(NoCowboySession.Event.Goal, { sessionID: deps.sessionID, goal: paused ?? null })
        yield* deps.sessions.updatePart({
          id: PartID.ascending(),
          messageID: deps.message.id,
          sessionID: deps.sessionID,
          type: "text",
          text: `${formatRoadmapHealth(health)}\n\nRoadmap run paused: fix these errors, then resume it. Nothing was merged or audited.`,
          ignored: true,
        })
        yield* Effect.logWarning("roadmap run paused: roadmap health errors", {
          errors: health.errors.map((issue) => issue.code),
        })
        return { kind: "blocked" } as const
      }
    }
    // A passing audit promotes in_review -> done and archives it, so the
    // pre-audit summary is stale by construction. Re-read it before the
    // completion decision, otherwise a successful final audit could never let
    // the run end.
    GoalService.ensureAuditBase(deps.sessionID, summary.done)
    const auditState = GoalService.get(deps.sessionID) ?? goal
    const auditResult = goal.roadmap
      ? yield* Effect.promise(() =>
          RoadmapAudit.runIfDue({ root, sessionID: deps.sessionID, goal: auditState }),
        )
      : { pending: false, ran: false, text: "" }
    if (auditResult.ran) summary = yield* Effect.promise(() => Autopilot.readRoadmap(root))
    const auditDue = auditResult.pending
    let audit = auditResult.text
    if (auditDue && !audit) {
      audit = Autopilot.auditInstruction({
        pending: true,
        merged: auditState.mergedSinceAudit,
        last: auditState.audit,
        inProgress: summary.inProgress,
      })
    }
    return { kind: "ok", summary, auditDue, audit } as const
  })
}

/** The repository a run works in: its worktree when isolated, the project otherwise. */
export function roadmapRoot(deps: Pick<TurnEndDeps, "directory" | "worktree">): string {
  return deps.worktree !== "/" ? deps.worktree : deps.directory
}
