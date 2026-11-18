import type { BatchReviewGate } from "@/nocowboy/audit/batch-review/production"
import type { BatchReviewVerdict } from "@/nocowboy/audit/batch-review"
import type { InteractionSurface } from "../touch-map"
import type { MergeAudit } from "../task-worktree-merge-audit"
import type { WorktreeRunOptions } from "../worktree-runner"

export type FinishQueueInput = {
  root: string
  /** Branch ids in merge-queue order. */
  ids: string[]
  message?: string
  /** Commands the rebase STACK must pass before any branch merges. */
  verify?: string[]
  /**
   * Queue semantics for a single id: after a CLEAN rebase onto a trunk that
   * moved since the review, re-anchor the APPROVED verdict to the tree that
   * will merge (the branch's own patch is preserved). The plain single-item
   * `finish` path stays strict — it never re-anchors, so a code drift there
   * still requires a re-review. The auto-merge queue sets this: two approved
   * items merge serially even when the second was reviewed before the first
   * landed.
   */
  reanchor?: boolean
  /**
   * Batch-review seam. The queue calls it with the items of a verified stack
   * and the one-hop import neighbours it already computed for the touch map,
   * before the first branch merges. A refusal (blocking cross-item finding, or
   * an `unchecked` review) stops the queue with the trunk untouched. Omitted
   * means no semantic gate — the deterministic stack verifier still applies.
   */
  batchReview?: BatchReviewGate
} & WorktreeRunOptions

export interface QueueFailureReport {
  id: string
  /** Raw verifier output that isolated this branch. */
  output: string
  /** The `FAIL <id>` block remediation parses. */
  report: string
}

export interface FinishQueueResult {
  ok: boolean
  merged: string[]
  failed: QueueFailureReport[]
  conflicts: string[]
  /** Verifier runs spent on this queue (stack check + bisection + re-check). */
  runs: number
  /** Verifier runs spent inside bisection alone (the O(log N) cost). */
  bisectionRuns: number
  /**
   * The stack verifier the queue resolved from the items themselves (project
   * override first, then each item's own directives). Absent for the single
   * delegated `finish` path; never empty for a stack run.
   */
  stackVerify?: string[]
  /** True when one id was given: finish ran exactly as before. */
  single: boolean
  /** The trunk commit a single-branch queue landed (the merge proof's HEAD). */
  sha?: string
  /** Merge gate of a single-branch queue, exactly as `finish` reported it. */
  audit?: MergeAudit
  /**
   * The deterministic touch map of the batch: which items ran/merged in which
   * window and the exact overlap that forced a split. Also the 1.27.0
   * `batch-review` interaction surface (single source, no second heuristic).
   */
  interaction?: InteractionSurface
  /** The last batch-review verdict of this queue run, when a seam was supplied. */
  batchReview?: BatchReviewVerdict
  error?: string
  cancelled?: boolean
  timedOut?: boolean
  worktreeKept?: boolean
  logPath?: string
}

/** A refused queue: the trunk, worktrees and branches are untouched. */
export function queueFailure(error: string, extra: Partial<FinishQueueResult> = {}): FinishQueueResult {
  return { ok: false, merged: [], failed: [], conflicts: [], runs: 0, bisectionRuns: 0, single: false, ...extra, error }
}
