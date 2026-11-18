// The finish composition root: the one trunk writer that commits, rebases,
// merges and writes the merge proof.

import { withTrunkLock, FOREIGN_SECTION_WAIT_MS } from "../trunk-lock"
import { cleanupEnvironmentForItem } from "@/nocowboy/governor/environment"
import { normalizeID } from "../id"
import { runFinish } from "../task-worktree-finish-run"
import type { FinishDeps, FinishInput, FinishResult } from "../task-worktree-finish-types"
import { finishGate } from "./review-gate"
import { commitTrunkDocs } from "./commit-docs"
import { sandboxSection } from "./sandbox-section"
import { commitWorktree, recoverInterrupted } from "./worktree-commit"
import { runVerify } from "./run-verify"
import { runLevelAAudit, runMergeGateAudit } from "./audit-run"
import { featureWithRenamedVerify } from "./verify-rename"
import { resolveSandboxForFinish } from "./sandbox"
import { humanBacklogGuard } from "./status"

const finishDeps: FinishDeps = {
  commitWorktree,
  finishGate,
  commitTrunkDocs,
  humanBacklogGuard,
  resolveSandboxForFinish,
  sandboxSection,
  runMergeGateAudit,
  recoverInterrupted,
  runVerify,
  featureWithRenamedVerify,
  runLevelAAudit,
}

export async function finishInternal(input: FinishInput): Promise<FinishResult> {
  return runFinish(input, finishDeps)
}

/** Classify a failed merge for metrics: never persist the raw error, never leak verifier output. */
function mergeFailureReason(result: Extract<FinishResult, { ok: false }>): string {
  if (result.cancelled) return "merge cancelled"
  if (result.timedOut) return "merge timed out"
  if (result.conflicts && result.conflicts.length > 0) return "merge conflict"
  if (result.auditGate && result.auditGate.ran && !result.auditGate.ok) return "audit diff gate failed"
  if (/verification failed/i.test(result.error)) return "verification failed"
  return "merge failed"
}

/** Finish with per-item merge metrics. The wrapper owns the merge span. */
export async function finish(input: FinishInput): Promise<FinishResult> {
  const item = normalizeID(input.id)
  if (!item) return finishInternal(input)
  const metrics = input.metrics
  if (metrics) metrics.record({ item, phase: "merge", state: "running", incrementAttempt: true })
  let result: FinishResult
  try {
    // One trunk writer: the whole commit/rebase/merge/metadata transaction is
    // serialized across runner processes, so two finishes cannot interleave
    // their read-modify-write of docs/roadmap.json.
    // A merge waits for a foreign merge/verify section, which can run for
    // minutes: the long wait is this call site's decision, not the default.
    result = await withTrunkLock(input.root, () => finishInternal(input), { timeoutMs: FOREIGN_SECTION_WAIT_MS })
  } finally {
    // The e2e lease is scratch state: it must not survive a finish, merge,
    // conflict or cancellation and leak ports/temp databases into the next run.
    cleanupEnvironmentForItem(item)
  }
  if (!metrics) return result
  if (result.ok) {
    metrics.record({ item, phase: "merge", state: "done", status: "merged", blockedReason: null })
    metrics.complete({ item, status: "merged" })
    return result
  }
  metrics.record({ item, phase: "merge", state: "failed", status: "in_progress", blockedReason: mergeFailureReason(result) })
  return result
}
