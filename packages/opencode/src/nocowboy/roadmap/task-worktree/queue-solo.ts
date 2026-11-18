import { renderBatchReviewVerdict, type BatchReviewVerdict } from "@/nocowboy/audit/batch-review"
import type { BatchReviewGate } from "@/nocowboy/audit/batch-review/production"
import type { FeatureReviewBatch } from "../archive"
import type { FinishInput, FinishResult } from "../task-worktree-finish-types"
import type { WorktreeRunOptions } from "../worktree-runner"
import { queueFailure, type FinishQueueResult } from "./queue-types"

/** The roadmap evidence for a gate verdict (or an explicit no-gate waiver). */
export function batchEvidenceFrom(verdict: BatchReviewVerdict | undefined): FeatureReviewBatch {
  const at = new Date().toISOString()
  return verdict
    ? {
        status: verdict.status,
        reason: verdict.reason,
        ...(verdict.batchId ? { batchId: verdict.batchId } : {}),
        ...(verdict.ruleVersion ? { ruleVersion: verdict.ruleVersion } : {}),
        at,
      }
    : {
        status: "waived",
        reason: "merged without a batch-review gate configured for this merge",
        at,
      }
}

/**
 * A batch of one has no cross-item surface, so this costs 0 LLM: the
 * interaction analysis records the skip ("batch has a single item"). It still
 * runs because completion-audit requires a recorded verdict for every real
 * merge, and because a blocked previous batch must stop this one too.
 */
async function soloVerdict(batchReview: BatchReviewGate | undefined, solo: string) {
  if (!batchReview) return { ok: true as const, verdict: undefined }
  try {
    const verdict = await batchReview({ items: [{ id: solo, changed: [] }], batchId: solo })
    if (!verdict.consequence.allowMerge) {
      return { ok: false as const, error: renderBatchReviewVerdict(verdict), verdict }
    }
    return { ok: true as const, verdict }
  } catch (error) {
    return {
      ok: false as const,
      error: `batch-review failed before the merge: ${error instanceof Error ? error.message : String(error)}`,
      verdict: undefined,
    }
  }
}

/** One id is delegated to `finish` unchanged: the queue must not alter it. */
export async function finishSolo(input: {
  inputRoot: string
  id: string
  message?: string | undefined
  batchReview?: BatchReviewGate | undefined
  options: WorktreeRunOptions
  finish: (input: FinishInput) => Promise<FinishResult>
}): Promise<FinishQueueResult> {
  const gated = await soloVerdict(input.batchReview, input.id)
  if (!gated.ok) return queueFailure(gated.error, { single: true, worktreeKept: true })
  const soloReview = gated.verdict
  const result = await input.finish({
    root: input.inputRoot,
    id: input.id,
    message: input.message,
    batch: batchEvidenceFrom(soloReview),
    ...input.options,
  })
  const review = soloReview ? { batchReview: soloReview } : {}
  if (result.ok) {
    return {
      ok: true,
      merged: [input.id],
      failed: [],
      conflicts: [],
      runs: 0,
      bisectionRuns: 0,
      single: true,
      sha: result.sha,
      audit: result.audit,
      ...review,
      logPath: result.logPath,
    }
  }
  return {
    ok: false,
    merged: [],
    failed: [],
    conflicts: result.conflicts ?? [],
    runs: 0,
    bisectionRuns: 0,
    single: true,
    error: result.error,
    cancelled: result.cancelled,
    timedOut: result.timedOut,
    worktreeKept: result.worktreeKept,
    ...review,
    logPath: result.logPath,
  }
}
