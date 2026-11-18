import type { SlotRelease } from "@/nocowboy/roadmap/slot-pool"
import { type TouchMap } from "@/nocowboy/roadmap/touch-map"
import { readSlotPool } from "@/nocowboy/roadmap/slot-pool"
import { releasesSlot } from "@/nocowboy/roadmap/slot-outcome"
import { selectAdmission } from "@/nocowboy/roadmap/pool-admission"
import { conflictSet } from "@/nocowboy/roadmap/touch-map"
import { batch as selectBatch, frontier as selectFrontier, touchMap as selectTouchMap } from "@/nocowboy/roadmap/batch-selection"
import type { RoadmapSummary } from "./summary"
import { batchWidth } from "./width"

/**
 * The items a run may start right now, in roadmap order, at most `width`.
 *
 * The policy lives in `roadmap/batch-selection.ts`; this wrapper only clamps
 * the width from the session goal. `batch` stays the admission source: it is
 * the only decider of WHICH item is ready.
 */
export function batch(summary: RoadmapSummary, width: number): string[] {
  return selectBatch(summary, batchWidth(width))
}

/**
 * The touch map of the candidates a run may start, or undefined when no item
 * declares a zone. This is the batch-selection half of the precheck.
 */
export function batchTouchMap(summary: RoadmapSummary, width: number): TouchMap | undefined {
  return selectTouchMap(summary, batchWidth(width))
}

/** The slot pool after one step: who holds a slot, who was released. */
export interface SlotPoolBatch {
  /**
   * Every active claim in roadmap order. This is the work in flight — the
   * set the continuation names and the harness provisions worktrees for.
   */
  active: string[]
  /** Ids claimed by this step: the items whose work may START now. */
  claimed: string[]
  /** Claims ended by this step (merged, blocked, abandoned…). */
  released: SlotRelease[]
  /** Slots still free after the step. */
  free: number
}

/**
 * The roadmap status of one item, computed from the summary's buckets. An id
 * the summary cannot classify is undefined: a stale claim must not be
 * mistaken for `done` (which would release its slot silently).
 */
export function summaryStatus(summary: RoadmapSummary, id: string): string | undefined {
  // The row's own normalized status is the truth. The bucket derivation below
  // is only a fallback for a hand-built summary: it cannot distinguish
  // `abandoned`/`cancelled`/`removed` from `planned` (all are non-actionable
  // and non-done), which would keep their claims forever (AC2).
  const status = summary.statuses?.[id]
  if (status) return status
  if (summary.merged.includes(id)) return "merged"
  if (summary.blocked.includes(id)) return "blocked"
  if (summary.inReview.includes(id)) return "in_review"
  if (summary.inProgress.includes(id)) return "in_progress"
  const known = summary.order ? summary.order.includes(id) : summary.remaining.includes(id)
  if (!known) return undefined
  return summary.remaining.includes(id) ? "planned" : "done"
}

/** The last recorded reason line of a note, if the roadmap has one. */
export function recordedReason(note: string | undefined): string | undefined {
  if (!note) return undefined
  const lines = note.split("\n").map((line) => line.trim()).filter((line) => line.length > 0)
  const blocked = [...lines].reverse().find((line) => line.startsWith("BLOCKED at "))
  if (blocked) return blocked
  return lines.length > 0 ? lines[lines.length - 1] : undefined
}

/**
 * The exact reason a claim releases its slot. A recorded note from the
 * roadmap wins (a reviewer finding, an audit reason, an abandonment note);
 * for a blocked item the unmet dependencies are the fallback. The reason is
 * never invented when the roadmap has one.
 */
export function releaseReasonFor(summary: RoadmapSummary, id: string): string | undefined {
  const recorded = recordedReason(summary.notes?.[id])
  if (recorded) return recorded
  if (!summary.blocked.includes(id)) return undefined
  const unmet = summary.blockedUnmet[id] ?? []
  return unmet.length > 0
    ? `blocked: unmet dependencies: ${unmet.join(", ")}`
    : "blocked: no unfinished dependency — it needs a decision/spec before it can run"
}

/**
 * One slot-pool step: release finished claims, adopt in-flight work, then
 * fill every free slot from the batch selector (`batch()` is the admission
 * source — it stays the only decider of WHICH item is ready).
 *
 * The pool is durable per project: a restart reads the same claims and never
 * claims an item that is already in flight. `fill: false` records releases
 * but grants no new slot, which is how completion-audit keeps new work out while it
 * is pending. A stuck review (spent subagent retry budget) has the same
 * effect: the harness releases finished claims and starts nothing until the
 * blocker is resolved.
 */
/**
 * Admission for one pool step.
 *
 * The pool fills every free slot: `batch` returns one window, which is a
 * correct parallel set but not a full pool. The frontier is the ordered
 * candidate list; the pool skips only what genuinely conflicts with a claim
 * that will still be live after this step's releases.
 */
export function poolAdmission(input: {
  root: string
  summary: RoadmapSummary
  width: number
  inFlight: readonly string[]
}): string[] {
  const frontier = selectFrontier(input.summary)
  const map = selectTouchMap(frontier.eligible, input.width)
  const live = (readSlotPool(input.root)?.claims ?? [])
    .map((claim) => claim.id)
    .filter((id) => !releasesSlot(summaryStatus(input.summary, id)))
  const ready = frontier.gated ? [] : frontier.candidates.length > 0 ? frontier.candidates : frontier.fallback
  return selectAdmission({
    ready,
    active: [...new Set([...live, ...input.inFlight])],
    width: input.width,
    conflicts: map ? conflictSet(map) : {},
  })
}
