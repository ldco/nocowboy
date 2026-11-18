/**
 * Finish, last steps: record the merge proof, remove the worktree and branch,
 * and report success.
 *
 * The proof is the ONLY artifact the status writer accepts for `merged`: it
 * names the reviewer's tree, the verify commands that ran on that same tree and
 * the audited merge. A cleanup failure is a warning, never a reason to hide a
 * merge that already landed.
 */

import { clearProofStaging, composeArtifact, writeMergeArtifact } from "./merge-artifact"
import { clearWorkerSession, clearApproval } from "./worker-session"
import { emitStep, failure, git } from "./task-worktree-git"
import { branchExists } from "./task-worktree-branch"
import { parseWorktreeList, taskWorktrees } from "./task-worktree-paths"
import type { FinishDeps, FinishMerged, FinishResult } from "./task-worktree-finish-types"

export async function proofStage(run: FinishMerged, deps: FinishDeps): Promise<{ ok: true; run: FinishMerged } | { ok: false; result: FinishResult }> {
  const { ctx, root, id, branch, logPath, headAfter, audit, rebasedTree, verifySection, stagedReview, sandbox } = run
  const treeResult = await git(ctx, root, ["rev-parse", "HEAD^{tree}"], "Дерево trunk", { quiet: true })
  if (!treeResult.ok) {
    return {
      ok: false,
      result: {
        ok: false,
        merged: true,
        error: [
          "post-merge audit passed, but the trunk tree could not be resolved, so the merge proof cannot be recorded.",
          `The merge landed at ${headAfter.slice(0, 12)}; the worktree and branch were kept.`,
          failure(treeResult, "git rev-parse failed"),
        ].join("\n"),
        audit,
        logPath,
        worktreeKept: true,
      },
    }
  }
  const mergeTree = treeResult.stdout.trim()
  if (mergeTree !== rebasedTree || mergeTree !== verifySection.tree || mergeTree !== stagedReview.reviewed_tree) {
    return {
      ok: false,
      result: {
        ok: false,
        merged: true,
        error: [
          "the merge proof chain does not agree on one tree: refusing to record a stale proof.",
          `reviewed: ${stagedReview.reviewed_tree.slice(0, 12)}`,
          `verified: ${verifySection.tree.slice(0, 12)}`,
          `merged:   ${mergeTree.slice(0, 12)}`,
          `The merge landed at ${headAfter.slice(0, 12)}; inspect it manually before continuing.`,
        ].join("\n"),
        audit,
        logPath,
        worktreeKept: true,
      },
    }
  }
  const proof = writeMergeArtifact(
    root,
    composeArtifact({
      feature: id,
      review: stagedReview,
      verify: verifySection,
      merge: {
        branch,
        merged_sha: run.tip,
        head: headAfter,
        tree: mergeTree,
        at: new Date().toISOString(),
        checks: audit.checks,
      },
      sandbox: deps.sandboxSection(sandbox.record),
    }),
  )
  if (!proof.ok) {
    return {
      ok: false,
      result: {
        ok: false,
        merged: true,
        error: [
          `the merge landed, but its audit artifact could not be recorded: ${proof.error}`,
          `The trunk is at ${headAfter.slice(0, 12)}; the worktree and branch were kept.`,
          'Run worktree(action="status") to reconcile once the artifact can be written.',
        ].join("\n"),
        audit,
        logPath,
        worktreeKept: true,
      },
    }
  }
  return { ok: true, run }
}

/** Remove the worktree and branch; every failure here is a warning. */
export async function cleanupStage(run: FinishMerged): Promise<void> {
  const { ctx, root, id, branch, directory, warnings } = run
  emitStep(ctx, "cleanup", "→ Удаление worktree и ветки")
  const removed = await git(ctx, root, ["worktree", "remove", "--force", directory], "Удаление worktree", { cleanup: true })
  if (!removed.ok) {
    if (removed.cancelled || removed.timedOut) {
      warnings.push(`очистка прервана (${removed.kind === "timeout" ? "таймаут" : "отмена"}); worktree сохранён: ${directory}`)
    } else {
      warnings.push(`worktree remove failed: ${failure(removed, "git failed")}`)
    }
  }
  const deleted = removed.ok ? await git(ctx, root, ["branch", "-d", branch], "Удаление ветки", { cleanup: true }) : undefined
  if (deleted && !deleted.ok) {
    if (deleted.cancelled || deleted.timedOut) {
      warnings.push(`очистка прервана; ветка ${branch} сохранена`)
    } else {
      warnings.push(`branch delete failed: ${failure(deleted, "git failed")}`)
    }
  }
  if (await branchExists(ctx, root, branch)) warnings.push(`branch ${branch} still exists after cleanup`)
  const remaining = await git(ctx, root, ["worktree", "list", "--porcelain"], "Проверка очистки", { quiet: true })
  if (remaining.ok && taskWorktrees(root, parseWorktreeList(remaining.stdout)).some((item) => item.id === id)) {
    warnings.push(`worktree for ${id} is still registered after cleanup`)
  }
  clearWorkerSession(root, id)
  clearApproval(root, id)
  clearProofStaging(root, id)
}

/** The success value, built after cleanup so warnings include cleanup failures. */
export function successResult(run: FinishMerged): FinishResult {
  return {
    ok: true,
    info: { id: run.id, directory: run.directory, branch: run.branch },
    sha: run.headAfter,
    committed: run.committed,
    warnings: run.warnings,
    audit: run.audit,
    verify: run.verifySection,
    ...(run.auditGate ? { auditGate: run.auditGate } : {}),
    logPath: run.logPath,
  }
}
