/**
 * Finish, steps 5-6: rebase the branch onto the trunk's current HEAD, then make
 * sure the reviewer's verdict still describes the tree the merge will land.
 *
 * A metadata-only drift (the roadmap status plus generated views that rode the
 * stage commit) is re-anchored to the rebased tree; a code drift is refused,
 * because the reviewer approved different content.
 */

import { isAllowedTrunkPath } from "./metadata"
import { readReviewSection, reanchorReview } from "./merge-artifact"
import { conflictsFromOutput } from "./task-worktree-merge-audit"
import { emitStep, failure, git, interrupted } from "./task-worktree-git"
import type { FinishDeps, FinishDocs, FinishResult, FinishReviewed, FinishTree } from "./task-worktree-finish-types"

type RebaseResult = { ok: true; run: FinishTree } | { ok: false; result: FinishResult }

export async function rebaseStage(run: FinishDocs, deps: FinishDeps): Promise<RebaseResult> {
  const { ctx, root, id, branch, directory, logPath, warnings, onto } = run
  emitStep(ctx, "rebase", `→ Rebase ${branch} на trunk ${onto.slice(0, 12)}`)
  const rebased = await git(ctx, directory, ["rebase", onto], "Rebase на trunk")
  if (!rebased.ok) {
    const conflicts = conflictsFromOutput(`${rebased.stdout}\n${rebased.stderr}`)
    warnings.push(...(await deps.recoverInterrupted(ctx, directory, true)))
    // Do not leave a "stage metadata" commit on the trunk for a stage that did
    // not merge: put the metadata back as uncommitted changes so the conductor
    // can finish again once the conflict is resolved.
    warnings.push(...(await run.rollbackDocs()))
    return {
      ok: false,
      result: {
        ok: false,
        error: [
          rebased.timedOut
            ? failure(rebased, "rebase timed out")
            : rebased.cancelled
              ? "Операция отменена пользователем во время rebase. Worktree и ветка сохранены."
              : `rebase onto ${onto.slice(0, 12)} failed; resolve the conflict inside ${directory}, then run finish again.`,
          ...(conflicts.length ? [`conflicted files: ${conflicts.join(", ")}`] : []),
          ...(warnings.length ? ["", "warnings:", ...warnings.map((item) => `  ${item}`)] : []),
        ].join("\n"),
        conflicts,
        logPath,
        cancelled: rebased.cancelled,
        timedOut: rebased.timedOut,
        worktreeKept: true,
      },
    }
  }
  const tipResult = await git(ctx, directory, ["rev-parse", "HEAD"], "HEAD ветки", { quiet: true })
  if (!tipResult.ok) {
    return {
      ok: false,
      result: {
        ok: false,
        error: failure(tipResult, "failed to resolve the task branch tip"),
        logPath,
        cancelled: tipResult.cancelled,
        timedOut: tipResult.timedOut,
      },
    }
  }
  const treeResult = await git(ctx, directory, ["rev-parse", "HEAD^{tree}"], "Дерево ветки", { quiet: true })
  if (!treeResult.ok) {
    warnings.push(...(await run.rollbackDocs()))
    return {
      ok: false,
      result: {
        ok: false,
        error: `could not resolve the rebased tree: ${failure(treeResult, "git rev-parse failed")}`,
        logPath,
        cancelled: treeResult.cancelled,
        timedOut: treeResult.timedOut,
        worktreeKept: true,
      },
    }
  }
  return {
    ok: true,
    run: {
      ...run,
      id,
      alreadyMerged: (await git(ctx, root, ["merge-base", "--is-ancestor", tipResult.stdout.trim(), "HEAD"], "merge-base", { quiet: true })).ok,
      tip: tipResult.stdout.trim(),
      rebasedTree: treeResult.stdout.trim(),
    },
  }
}

/**
 * The rebase can change the tree the reviewer saw (the trunk moved). Two cases
 * are distinguished by WHAT changed: code changed means the verdict is stale;
 * only harness metadata changed means the approved code is untouched, so the
 * same verdict is re-anchored to the tree that will merge. That is what lets a
 * merge queue stack approved branches.
 */
export async function reanchorStage(run: FinishTree, deps: FinishDeps): Promise<{ ok: true; run: FinishReviewed } | { ok: false; result: FinishResult }> {
  const { ctx, root, id, logPath, warnings, rebasedTree, input } = run
  let stagedReview = readReviewSection(root, id)
  if (!stagedReview.ok) {
    warnings.push(...(await run.rollbackDocs()))
    return { ok: false, result: { ok: false, error: stagedReview.error, logPath, worktreeKept: true } }
  }
  if (stagedReview.section.reviewed_tree === rebasedTree) {
    return { ok: true, run: { ...run, stagedReview: stagedReview.section } }
  }
  const drift = await git(
    ctx,
    root,
    ["diff", "--name-only", stagedReview.section.reviewed_tree, rebasedTree],
    "Дрейф дерева ревью",
    { quiet: true },
  )
  const drifted = drift.ok ? drift.stdout.split("\n").map((line) => line.trim()).filter(Boolean) : []
  // The same metadata contract as the drift gate (ADR-018): metadata that rode
  // the stage commit is not "code changed since review".
  const code = drifted.filter((file) => !isAllowedTrunkPath(file, input.roadmap))
  if (!drift.ok || code.length > 0) {
    warnings.push(...(await run.rollbackDocs()))
    return {
      ok: false,
      result: {
        ok: false,
        error: [
          `stale review: the reviewer covered tree ${stagedReview.section.reviewed_tree.slice(0, 12)}, but the rebase produced ${rebasedTree.slice(0, 12)}.`,
          ...(code.length > 0 ? [`changed code since review: ${code.join(", ")}`] : []),
          "The reviewer must approve the content that merges. Re-run the reviewer on the rebased worktree, then finish again.",
          "The worktree (rebased) and branch were kept; the trunk was not changed.",
        ].join("\n"),
        logPath,
        worktreeKept: true,
      },
    }
  }
  const reanchored = reanchorReview(root, id, rebasedTree)
  if (!reanchored.ok) {
    warnings.push(...(await run.rollbackDocs()))
    return {
      ok: false,
      result: { ok: false, error: `could not re-anchor the review to the rebased tree: ${reanchored.error}`, logPath, worktreeKept: true },
    }
  }
  const refreshed = readReviewSection(root, id)
  if (!refreshed.ok) {
    warnings.push(...(await run.rollbackDocs()))
    return { ok: false, result: { ok: false, error: refreshed.error, logPath, worktreeKept: true } }
  }
  warnings.push(`review re-anchored to the rebased tree ${rebasedTree.slice(0, 12)} (metadata-only drift)`)
  return { ok: true, run: { ...run, stagedReview: refreshed.section } }
}
