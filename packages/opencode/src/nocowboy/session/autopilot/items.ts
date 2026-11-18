import { roadmapGate } from "../stage-machine"
import { STALL_ESCALATE, STALL_STOP } from "./limits"
import { type Goal } from "../goal"

import type { RoadmapSummary } from "./summary"

/**
 * The roadmap item the run is on right now: the first `in_progress` item, or
 * the first actionable one when nothing is in progress. Returns undefined for
 * a custom (non-roadmap) goal or an unreadable roadmap — the indicator then
 * shows the mode and turn without inventing a stage.
 */
export function currentStage(summary: RoadmapSummary): string | undefined {
  if (!summary.hasFeatures) return undefined
  return roadmapGate({
    hasFeatures: summary.hasFeatures,
    actionable: summary.actionable,
    inProgress: summary.inProgress,
    inReview: summary.inReview,
    merged: summary.merged,
  }).item
}

/**
 * The remaining work as a checklist for the sidebar: the actionable items
 * with `in_progress`/`pending` status, in roadmap order. This is what the
 * "Roadmap" sidebar section renders (reusing TodoItem), so the list a run is
 * walking through is visible while it runs.
 */
export function actionItems(summary: RoadmapSummary): { id: string; status: string }[] {
  const inProgress = new Set(summary.inProgress)
  const inReview = new Set(summary.inReview)
  const merged = new Set(summary.merged)
  return [...summary.inReview, ...summary.merged, ...summary.actionable].map((id) => ({
    id,
    status: merged.has(id) ? "merged" : inReview.has(id) ? "in_review" : inProgress.has(id) ? "in_progress" : "pending",
  }))
}

/**
 * Whether a roadmap autopilot run may end. It is not enough that every item
 * is terminal: the whole-roadmap audit (completion-audit) must have covered the last
 * merge. `auditDue` is true while a merge is unaudited or the done-count has
 * moved past the last passing audit, so a run that finishes its final item
 * still has to pass the audit before the goal is cleared. This is the gate
 * that prevents "roadmap complete" from hiding an unaudited final merge.
 */
export function runShouldEnd(goal: Goal, summary: RoadmapSummary, auditDue: boolean): boolean {
  return goal.roadmap === true && roadmapComplete(summary) && !auditDue
}

/**
 * Whether the run has no machine work left and only escalated items remain.
 *
 * This is the honest end of a self-healing run (ADR-024): the harness did
 * everything it could, a human owes the next move, and the run must say so
 * instead of spinning until the turn budget or reporting "done".
 */
export function humanBlockedStop(summary: RoadmapSummary): { stop: boolean; items: string[]; text?: string } {
  if (!summary.hasFeatures) return { stop: false, items: [] }
  const escalated = new Set(summary.escalated ?? [])
  const unverifiable = summary.unverifiable ?? []
  // An unescalated blocker still needs the harness to try a machine fix first.
  if (summary.blocked.some((id) => !escalated.has(id))) return { stop: false, items: [] }
  // In-flight and merged work is machine work even when its feature lacks a
  // runnable proof: an in_progress/in_review worker is doing real work, so the
  // run must not stop while it is active. Unverifiable only removes the work
  // the run may START (the actionable/unblock/rework frontier), not the work
  // already claimed.
  const blockedSet = new Set(summary.blocked)
  const unverifiableSet = new Set(unverifiable)
  const machineWork = [
    ...summary.inProgress,
    ...summary.inReview,
    ...summary.merged,
    ...summary.actionable.filter((id) => !unverifiableSet.has(id)),
    ...summary.unblock.filter((id) => !unverifiableSet.has(id)),
    ...(summary.rework ?? []).filter((id) => !unverifiableSet.has(id)),
  ].filter((id) => !blockedSet.has(id))
  if (machineWork.length > 0) return { stop: false, items: [] }
  const items = [...summary.blocked, ...unverifiable.filter((id) => !summary.blocked.includes(id))]
  if (items.length === 0) return { stop: false, items: [] }
  const verifyNote =
    unverifiable.length > 0
      ? ` ${unverifiable.length} ready item(s) lack a runnable verify directive: ${unverifiable.join(", ")}. Author the proof in the backlog ticket and run \`nocowboy roadmap backfill-verify\`.`
      : ""
  return {
    stop: true,
    items,
    text: `Roadmap run paused: ${items.length} item(s) need a human — ${items.join(", ")}. The rest of the roadmap has no machine work left.${verifyNote}`,
  }
}

/** True when a readable roadmap has no actionable items left. */
export function roadmapComplete(summary: RoadmapSummary): boolean {
  return roadmapGate({
    hasFeatures: summary.hasFeatures,
    actionable: summary.actionable,
    inProgress: summary.inProgress,
    inReview: summary.inReview,
    merged: summary.merged,
    blocked: summary.blocked,
  }).complete
}

/**
 * Whether the LLM judge is needed to decide the goal. A roadmap goal is
 * decided deterministically from the roadmap, so the transcript-only judge is
 * skipped while the roadmap is readable — that removes the false-positive
 * "met" stop that ended a run at the R01 → R02 boundary. A custom goal, or a
 * roadmap goal whose roadmap cannot be read, still needs the judge.
 */
export function judgeRequired(roadmap: boolean, summary: RoadmapSummary): boolean {
  return !roadmap || !summary.hasFeatures
}

/**
 * React to a stage that never changes across continuations. A run that keeps
 * working the same in-progress stage turn after turn is either legitimately
 * large or stuck; after STALL_ESCALATE the run is warned to make a decision,
 * and after STALL_STOP the harness stops injecting so it cannot burn tokens
 * forever on a wedged stage.
 */
export function stallAction(input: {
  key: string
  previous?: { key: string; count: number }
}): { action: "continue" | "escalate" | "stop"; count: number } {
  if (!input.key) return { action: "continue", count: 0 }
  const count = input.previous && input.previous.key === input.key ? input.previous.count + 1 : 1
  if (count >= STALL_STOP) return { action: "stop", count }
  if (count >= STALL_ESCALATE) return { action: "escalate", count }
  return { action: "continue", count }
}
