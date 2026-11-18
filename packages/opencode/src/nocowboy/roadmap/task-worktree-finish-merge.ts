/**
 * Finish, steps 8-9: the fast-forward merge, then the deterministic post-merge
 * audit that proves the merge landed what the branch contained.
 *
 * The merge is the point of no return for the branch; the audit is the point of
 * no return for the trunk. A failed audit rolls the trunk back and keeps the
 * worktree, which lives in `task-worktree-finish-rollback.ts`.
 */

import { isHarnessStatePath, isAllowedTrunkPath } from "./metadata"
import { emitStep, failure, git, interrupted, type GitResult } from "./task-worktree-git"
import { conflictsFromOutput, evaluateMergeAudit } from "./task-worktree-merge-audit"
import { parseStatus } from "./task-worktree-status"
import { rollbackTrunkAfterAudit } from "./task-worktree-finish-rollback"
import type { FinishDeps, FinishMerged, FinishResult, FinishVerified } from "./task-worktree-finish-types"
import * as WorkspaceLease from "@/nocowboy/workspace/lease"

type Drift = Extract<ReturnType<typeof WorkspaceLease.assertTrunkStable>, { ok: false }>

/** The refusal for a trunk that moved outside the roadmap metadata. */
async function trunkDriftRefusal(run: FinishVerified, drift: Drift): Promise<FinishResult> {
  const { ctx, root, logPath } = run
  // Split what a human can actually act on: a commit is a history change, an
  // uncommitted path is a working-tree change.
  const status = await git(ctx, root, ["status", "--porcelain", "--untracked-files=all"], "Состояние trunk", { quiet: true })
  const dirty = status.ok ? new Set(parseStatus(status.stdout).map((entry) => entry.path)) : new Set<string>()
  const uncommitted = drift.files.filter((file) => dirty.has(file))
  const committed = drift.files.filter((file) => !dirty.has(file))
  const range = drift.since && drift.head ? `${drift.since}..${drift.head}` : undefined
  const log = range ? await git(ctx, root, ["log", "--oneline", range], "Коммиты trunk", { quiet: true }) : undefined
  const commits = log?.ok ? log.stdout.split("\n").map((line) => line.trim()).filter(Boolean) : []
  const from = drift.since.slice(0, 12) || "(unknown)"
  const to = drift.head.slice(0, 12) || "(unknown)"
  return {
    ok: false,
    error: [
      "trunk drift outside the roadmap metadata; the merge was not attempted:",
      ...drift.files.map((file) => `  ${file}`),
      ...(committed.length > 0 ? ["", `committed outside the stage (${committed.length}):`, ...committed.map((file) => `  ${file}`)] : []),
      ...(uncommitted.length > 0 ? ["", `uncommitted in the trunk (${uncommitted.length}):`, ...uncommitted.map((file) => `  ${file}`)] : []),
      ...(commits.length > 0 ? ["", "foreign commits:", ...commits.map((line) => `  ${line}`)] : []),
      "",
      `trunk HEAD moved from ${from} to ${to}.`,
      "The cause is the TRUNK, not this worktree: the worktree, the branch and the review verdict are untouched.",
      "Bring the trunk back to the stage anchor, or move those commits to their own branch, then finish again.",
      "Do NOT reset --hard and do NOT revert blindly: those commits may be real work.",
      "A file this stage legitimately generates belongs in nocowboy.json → roadmap.metadata_paths so it joins the stage metadata commit.",
    ].join("\n"),
    logPath,
    worktreeKept: true,
  }
}

/** Why the fast-forward merge did not land. */
function mergeFailureMessage(merged: GitResult, branch: string, conflicts: string[]): string[] {
  const reason = merged.cancelled
    ? "Операция отменена пользователем во время слияния. Trunk восстановлен, worktree и ветка сохранены."
    : merged.timedOut
      ? failure(merged, "merge timed out")
      : `fast-forward merge of ${branch} failed: ${failure(merged, "git merge failed")}`
  return [reason, ...(conflicts.length ? [`conflicted files: ${conflicts.join(", ")}`] : [])]
}

/** The fast-forward merge, guarded by the trunk-drift check. */
export async function mergeStage(run: FinishVerified, deps: FinishDeps): Promise<{ ok: true; run: FinishVerified } | { ok: false; result: FinishResult }> {
  const { ctx, root, id, branch, logPath, warnings, alreadyMerged, input } = run
  if (alreadyMerged) emitStep(ctx, "merge", `→ Ветка ${branch} уже влита в trunk`)
  // Trunk drift: the run owns the working tree, so a commit or edit that landed
  // outside the roadmap metadata means a foreign writer. Stop BEFORE the merge.
  const drift = WorkspaceLease.assertTrunkStable(root, (file) => isAllowedTrunkPath(file, input.roadmap))
  if (!drift.ok) return { ok: false, result: await trunkDriftRefusal(run, drift) }

  const merged = alreadyMerged ? undefined : await git(ctx, root, ["merge", "--ff-only", branch], "Слияние с trunk")
  if (merged && !merged.ok) {
    const conflicts = conflictsFromOutput(`${merged.stdout}\n${merged.stderr}`)
    const recovery = interrupted(merged) ? await deps.recoverInterrupted(ctx, root, false) : []
    warnings.push(...recovery)
    warnings.push(...(await run.rollbackDocs()))
    return {
      ok: false,
      result: {
        ok: false,
        error: [
          ...mergeFailureMessage(merged, branch, conflicts),
          ...(warnings.length ? ["", "warnings:", ...warnings.map((item) => `  ${item}`)] : []),
        ].join("\n"),
        conflicts,
        logPath,
        cancelled: merged.cancelled,
        timedOut: merged.timedOut,
        worktreeKept: true,
      },
    }
  }
  // The merge is the run's own trunk movement: observe it before the next
  // stage's drift check.
  if (!alreadyMerged) WorkspaceLease.noteTrunk(root)
  return { ok: true, run }
}

/** The post-merge audit: cheap, deterministic, run on every finish. */
export async function auditMergedStage(run: FinishVerified, deps: FinishDeps): Promise<{ ok: true; run: FinishMerged } | { ok: false; result: FinishResult }> {
  const { ctx, root, id, logPath, alreadyMerged, tip, onto } = run
  emitStep(ctx, "audit", "→ Аудит слияния")
  const after = await git(ctx, root, ["rev-parse", "HEAD"], "HEAD trunk", { quiet: true })
  const headAfter = after.ok ? after.stdout.trim() : ""
  const ancestor = (await git(ctx, root, ["merge-base", "--is-ancestor", tip, "HEAD"], "merge-base", { quiet: true })).ok
  const treeEqual = (await git(ctx, root, ["diff", "--quiet", tip, "HEAD"], "tree diff", { quiet: true })).ok
  const dirty = await git(ctx, root, ["status", "--porcelain", "--untracked-files=all"], "Состояние trunk", { quiet: true })
  const trunkDirty = dirty.ok ? parseStatus(dirty.stdout).map((entry) => entry.path).filter((file) => !isHarnessStatePath(file)) : []
  const audit = evaluateMergeAudit({
    head: headAfter,
    branchTip: tip,
    ancestor,
    treeEqual,
    trunkDirty: dirty.ok ? trunkDirty : [`status failed: ${failure(dirty, "unknown error")}`],
    alreadyMerged,
  })
  if (audit.ok) return { ok: true, run: { ...run, headAfter, audit } }
  const result = await rollbackTrunkAfterAudit({ run, headAfter, audit, onto, id, trunkDirty, statusReadable: dirty.ok }, deps)
  return { ok: false, result }
}
