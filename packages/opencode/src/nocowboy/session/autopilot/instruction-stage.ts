import type { ExhaustedTask } from "@/nocowboy/roadmap/worker-session"
import { splitInReview, type PreflightStages } from "../preflight-stages"

import { batch } from "./pool"
import { poolBatch } from "./pool-batch"
import { batchWidth } from "./width"

export function stageInstruction(
  /** Work in flight: pool active claims, not only roadmap `in_progress` rows. */
  inProgress: string[],
  parallel = 1,
  auditDue = false,
  blocked = false,
  inReview: readonly string[] = [],
  stuckReviews: readonly ExhaustedTask[] = [],
  /** Newly claimed this step; the only new work the conductor may start. */
  claimed: readonly string[] = [],
  /** Durable per-item stage: an approved-but-unmerged item needs its worker. */
  stages?: PreflightStages,
): string {
  // A spent review budget is the first blocker: the item cannot progress on
  // its own, so the continuation must not tell the conductor to start a
  // batch. This is the turn-boundary half of the same gate `poolBatch`
  // enforces with `fill: false`.
  if (stuckReviews.length > 0) {
    const items = [...new Set(stuckReviews.map((stuck) => stuck.item))]
    return [
      "BLOCKED — subagent retry budget exhausted (fix this before any new item):",
      ...stuckReviews.map(
        (stuck) =>
          `- ${stuck.item}: ${stuck.agent} interrupted ${stuck.attempts}/${stuck.max} times — resume that ${stuck.agent} with the recorded finding, or mark the item blocked with it`,
      ),
      `NEXT STEP: unblock ${items.join(", ")} first — no new item may start while it is stuck.`,
    ].join("\n")
  }
  const stage = stageCore(inProgress, parallel, auditDue, blocked, claimed)
  // A review in flight is named without forbidding the batch: the other
  // slots are independent, but this item's reviewer must not be forgotten.
  // An approved item the verifier refused is named apart: it needs its worker.
  const { reviewing, needsWorker } = splitInReview(inReview, stages)
  const gates: string[] = []
  if (needsWorker.length > 0) {
    gates.push(
      `ITS WORKER MUST FIX: ${needsWorker.join(", ")} — the merge verifier refused it after an APPROVED review; resume that item's SAME worker with the finding, then review it again.`,
    )
  }
  if (reviewing.length > 0) {
    gates.push(
      `REVIEW GATE: ${reviewing.join(", ")} ${reviewing.length === 1 ? "is" : "are"} with the reviewer — resume that reviewer, record the verdict and merge the item before starting new work.`,
    )
  }
  if (gates.length === 0) return stage
  return [...gates, stage].join("\n")
}

export function stageCore(
  inProgress: string[],
  parallel: number,
  auditDue: boolean,
  blocked: boolean,
  claimed: readonly string[] = [],
): string {
  if (blocked && inProgress.length === 0) {
    return "Blocked work is open. Do NOT start a new item: resolve the blocker described below first (a dependency, or an architect/planner decision), then reopen the item."
  }
  if (auditDue) {
    if (inProgress.length > 0) {
      return [
        `A merged stage is awaiting the whole-roadmap audit, but these items are still in_progress: ${inProgress.join(", ")}.`,
        "Approve any in-flight work once its reviewer passes; worktree review records in_review, and the harness finish moves only approved merged work to merged — never done, and never an unmerged item.",
        "Then run the audit. Do NOT start a new item.",
      ].join("\n")
    }
    return [
      "The run has drained: merged work is waiting for completion-audit.",
      "It runs automatically at this turn boundary and inside a draining worktree finish, so do NOT schedule it as a separate step and do NOT start a new worktree.",
      "Only if the audit could not run (or its last verdict is FAILED at an unchanged HEAD) call completion_audit(action=\"run\") yourself, then report its real verdict — never the word \"pending\".",
    ].join("\n")
  }
  const width = batchWidth(parallel)
  if (inProgress.length > 0) {
    if (width > 1) {
      return [
        `Items in flight (slot pool): ${inProgress.join(", ")}. Their roadmap rows may still read \`planned\` until they merge — this list, not the status column, is the work in flight.`,
        ...(claimed.length > 0
          ? [`Newly claimed by the harness in this step: ${claimed.join(", ")}. Start these beside the resumed work; never start an item the harness did not claim.`]
          : ["The resume barrier is still open: finish the listed work before any new item may start."]),
        `This run keeps up to ${width} independent items in flight (one slot each), one worker and one worktree per item.`,
        "Dispatch a worker now for any listed item that has none yet; for a worker that already finished, start that item's reviewer immediately instead of launching a second worker. Issue the pool's worker calls in ONE assistant message so they run concurrently.",
        "The harness advances each item independently: a finished worker goes to in_review, its reviewer runs next, and an APPROVED verdict enqueues and merges that item — a fast item never waits for the slowest worker. A merged item frees its slot, and the harness claims the next ready item at once when the resume barrier is drained. Per-item review is not an integration review; cross-item protection is depends_on + the merge queue + completion-audit. Completion audit alone promotes merged work to done and runs when the pool drains.",
      ].join("\n")
    }
    return [
      `A stage is still in progress in docs/roadmap.json: ${inProgress.join(", ")}.`,
      "Finish it — implement, test, call worktree review (in_review), get it reviewer-confirmed, then run worktree finish, which moves it to merged.",
      "Do NOT mark it done yourself. Do NOT start another roadmap item until completion-audit promotes it.",
    ].join("\n")
  }
  if (width > 1) {
    return [
      `No roadmap item is in progress. Start the next batch of up to ${width} independent items:`,
      "one worker and one worktree per item, all worker task calls in ONE assistant message so they run concurrently.",
      "Then review each item as soon as its worker finishes — do not wait for the whole batch — and let the merge queue merge approved items in roadmap order. The pool is the width cap, never a wave and never a review barrier: every freed slot is refilled from the next ready item.",
    ].join("\n")
  }
  return [
    "No roadmap item is in progress. Start the next planned item as a full stage:",
    "implement (worker) → worktree review (in_review) → reviewer gate → worktree finish (merged) → completion-audit → done.",
  ].join("\n")
}

/**
 * The deterministic isolation protocol carried by every continuation. The
 * harness prepares the worktrees (see TaskWorktree.ensure at the call site);
 * this text only tells the conductor where they are and what must happen
 * before the item may be marked done. It is explicit because the default
 * failure mode — a worker editing the human's working tree because nobody
 * passed `directory` — is exactly what isolation exists to prevent.
 */
