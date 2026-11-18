import { stepSlots } from "@/nocowboy/roadmap/slot-pool"
import type { ExhaustedTask } from "@/nocowboy/roadmap/worker-session"
import type { RoadmapSummary } from "./summary"
import type { SlotPoolBatch } from "./pool"
import { summaryStatus } from "./pool"
import { releaseReasonFor } from "./pool"
import { poolAdmission } from "./pool"
import { batchWidth } from "./width"

export interface PoolBatchInput {
  root: string
  summary: RoadmapSummary
  width: number
  /** `in_progress` rows the roadmap already names. Defaults to the summary. */
  inProgress?: string[]
  /** Items with an existing task worktree (durable in-flight evidence). */
  existingWorktrees?: string[]
  /**
   * Whether `existingWorktrees` is the COMPLETE open-worktree set. Only then
   * may a claim with no worktree be released: an unknown set would release
   * live work. Isolation-off runs cannot answer this and never reconcile.
   */
  worktreeEvidence?: boolean
  /** Completion audit is pending: release finished claims, claim nothing new. */
  fill?: boolean
  /** Items whose subagent retry budget is spent: claim nothing new. */
  stuckReviews?: readonly ExhaustedTask[]
  now?: string
}

/**
 * in_review is in flight: its claim must survive a lost pool file and it must
 * never be replaced by a fresh planned item while the review is open.
 *
 * With the COMPLETE worktree set known, the worktree is the only honest
 * evidence of work in flight. An `in_progress`/`in_review` row with no
 * worktree is a ghost (a demotion, a dead start, an aborted run): adopting it
 * would spend a slot on work nobody is doing and, past the width, freeze the
 * refill for the whole pool — the PM4 incident where 28 ghost rows left zero
 * free slots.
 */
function inFlightOf(input: PoolBatchInput, inProgress: string[]): string[] {
  if (input.worktreeEvidence === true) return [...new Set(input.existingWorktrees ?? [])]
  return [...new Set([...inProgress, ...input.summary.inReview, ...(input.existingWorktrees ?? [])])]
}

/**
 * The order fallback keeps a hand-built summary (tests, a caller without the
 * new field) deterministic without inventing a different sequence.
 */
function orderOf(summary: RoadmapSummary, inFlight: string[]): string[] {
  if (summary.order && summary.order.length > 0) return summary.order
  return [...new Set([...inFlight, ...summary.inReview, ...summary.merged, ...summary.actionable])]
}

/**
 * Statuses must cover the durable claims, not only this step's candidates: an
 * item promoted to `done` by completion-audit has to release its slot too, and
 * `done` rows are in none of the summary's active buckets.
 */
function statusesOf(summary: RoadmapSummary, ids: Iterable<string>): Record<string, string | undefined> {
  const statuses: Record<string, string | undefined> = {}
  for (const id of ids) statuses[id] = summaryStatus(summary, id)
  return statuses
}

/**
 * A release reason for every id that has one: the recorded note first (a
 * blocked finding, an abandonment note), the blocked fallback otherwise.
 */
function reasonsOf(summary: RoadmapSummary, ids: Iterable<string>): Record<string, string> {
  const reasons: Record<string, string> = {}
  for (const id of ids) {
    const reason = releaseReasonFor(summary, id)
    if (reason) reasons[id] = reason
  }
  return reasons
}

function slotPlanInput(input: PoolBatchInput, plan: {
  width: number
  order: string[]
  admission: string[]
  statuses: Record<string, string | undefined>
  inFlight: string[]
  reasons: Record<string, string>
}) {
  const stuck = input.stuckReviews ?? []
  const summary = input.summary
  return {
    root: input.root,
    width: plan.width,
    order: plan.order,
    admission: plan.admission,
    statuses: plan.statuses,
    inFlight: plan.inFlight,
    reasons: plan.reasons,
    ...(summary.order ? { known: summary.order } : {}),
    ...(summary.dependencies ? { deps: summary.dependencies } : {}),
    ...(summary.satisfied ? { satisfied: summary.satisfied } : {}),
    ...(summary.unverifiable ? { ineligible: summary.unverifiable } : {}),
    ...(input.fill === false || stuck.length > 0 ? { fill: false } : {}),
    ...(input.worktreeEvidence === true ? { reconcileClaims: true } : {}),
    now: input.now ?? new Date().toISOString(),
  }
}

export function poolBatch(input: PoolBatchInput): SlotPoolBatch {
  const width = batchWidth(input.width)
  const inProgress = input.inProgress ?? input.summary.inProgress
  const inFlight = inFlightOf(input, inProgress)
  const admission = poolAdmission({ root: input.root, summary: input.summary, width, inFlight })
  const order = orderOf(input.summary, inFlight)
  const ids = new Set([
    ...order,
    ...admission,
    ...inFlight,
    ...input.summary.inReview,
    ...input.summary.merged,
    ...input.summary.blocked,
  ])
  const plan = stepSlots(
    slotPlanInput(input, {
      width,
      order,
      admission,
      statuses: statusesOf(input.summary, ids),
      inFlight,
      reasons: reasonsOf(input.summary, ids),
    }),
  )
  return { active: plan.active, claimed: plan.claimed, released: plan.released, free: plan.free }
}
