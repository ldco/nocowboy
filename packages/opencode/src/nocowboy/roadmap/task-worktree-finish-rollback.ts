/**
 * Undo a merge that landed but failed its own audit.
 *
 * Uncommitted trunk edits are preserved in a stash before `reset --hard` and
 * popped back after, because they are exactly what the dirty-trunk check found.
 * Only a NEWLY created stash is popped: `stash push` exits 0 with no changes,
 * and popping then would apply some unrelated older stash.
 */

import { failure, git } from "./task-worktree-git"
import type { MergeAudit } from "./task-worktree-merge-audit"
import type { FinishDeps, FinishResult, FinishVerified } from "./task-worktree-finish-types"
import * as WorkspaceLease from "@/nocowboy/workspace/lease"

interface RollbackInput {
  run: FinishVerified
  headAfter: string
  audit: MergeAudit
  onto: string
  id: string
  trunkDirty: string[]
  /** False when `git status` failed: a rollback then risks destroying user work. */
  statusReadable: boolean
}

/** The rollback's own result shape: `merged` is true, the trunk was undone. */
type RollbackResult = {
  ok: false
  error: string
  merged: true
  rolledBack: boolean
  audit: MergeAudit
  logPath: string
  worktreeKept: true
}

const failedChecks = (audit: MergeAudit) =>
  audit.checks.filter((check) => !check.ok).map((check) => `- ${check.name}${check.detail ? `: ${check.detail}` : ""}`)

/** Preserve uncommitted trunk edits in a NEWLY created stash, or refuse. */
async function stashTrunkEdits(
  run: FinishVerified,
  audit: MergeAudit,
  trunkDirty: string[],
): Promise<{ ok: true; stash?: string } | { ok: false; result: RollbackResult }> {
  if (trunkDirty.length === 0) return { ok: true }
  const { ctx, root, id, logPath } = run
  const before = await git(ctx, root, ["rev-parse", "--verify", "--quiet", "refs/stash"], "stash ref", { quiet: true })
  const stashed = await git(ctx, root, ["stash", "push", "-u", "-m", `nocowboy: trunk edits during ${id} finish`], "Сохранение правок trunk", {
    quiet: true,
  })
  const after = await git(ctx, root, ["rev-parse", "--verify", "--quiet", "refs/stash"], "stash ref", { quiet: true })
  const created = stashed.ok && after.ok && after.stdout !== (before.ok ? before.stdout : "")
  if (created) return { ok: true, stash: after.stdout }
  // `stash push` exits 0 with no changes; popping then would apply an unrelated
  // older stash. A rollback without the edits preserved risks data loss.
  return {
    ok: false,
    result: {
      ok: false,
      error: [
        "post-merge audit failed and the uncommitted trunk edits could not be preserved in a stash.",
        "Automatic rollback was skipped to avoid data loss; inspect the trunk manually.",
        ...failedChecks(audit),
        "The worktree and branch were kept.",
      ].join("\n"),
      merged: true,
      rolledBack: false,
      audit,
      logPath,
      worktreeKept: true,
    },
  }
}

/** The final report: what was undone, what was preserved, and why. */
function rollbackReport(input: RollbackInput, reset: boolean, uncommit: boolean, stash: string | undefined): RollbackResult {
  const { run, audit } = input
  const logPath = run.logPath
  const rolledBack = reset && (!run.docs.committed || uncommit)
  const preserved = stash
    ? rolledBack
      ? ` Uncommitted trunk edits were preserved (stash ${stash.slice(0, 12)}).`
      : ` Uncommitted trunk edits remain in stash ${stash.slice(0, 12)}.`
    : ""
  const uncommitted = rolledBack && run.docs.committed ? " The stage-metadata commit was uncommitted." : ""
  return {
    ok: false,
    error: [
      rolledBack
        ? "post-merge audit failed; the trunk was rolled back to the pre-merge commit." + uncommitted + preserved
        : "post-merge audit failed and the automatic rollback did not complete; inspect the trunk before continuing." + preserved,
      ...failedChecks(audit),
      "The worktree and branch were kept; investigate before finishing again.",
    ].join("\n"),
    merged: true,
    rolledBack,
    audit,
    logPath,
    worktreeKept: true,
  }
}

export async function rollbackTrunkAfterAudit(input: RollbackInput, _deps: FinishDeps): Promise<FinishResult> {
  const { run, headAfter, audit, onto, trunkDirty } = input
  const { ctx, root, logPath, warnings, docs, preDocsHead } = run
  // If the status itself is unreadable we cannot tell whether `reset --hard`
  // would destroy user work; never risk it.
  if (!input.statusReadable) {
    return {
      ok: false,
      error: [
        "post-merge audit failed because the trunk status could not be read.",
        "Automatic rollback was skipped to avoid destroying uncommitted work; inspect the trunk manually.",
        ...failedChecks(audit),
        "The worktree and branch were kept.",
      ].join("\n"),
      merged: true,
      rolledBack: false,
      audit,
      logPath,
      worktreeKept: true,
    }
  }
  const stashed = await stashTrunkEdits(run, audit, trunkDirty)
  if (!stashed.ok) return stashed.result
  const reset = await git(ctx, root, ["reset", "--hard", onto], "Откат trunk", { quiet: true })
  if (!reset.ok) warnings.push(`trunk rollback failed: ${failure(reset, "unknown error")}`)
  else WorkspaceLease.noteTrunk(root)
  const uncommit =
    reset.ok && docs.committed && preDocsHead
      ? await git(ctx, root, ["reset", "--mixed", preDocsHead], "Откат метаданных", { quiet: true })
      : undefined
  if (uncommit && !uncommit.ok) warnings.push(`metadata commit rollback failed: ${failure(uncommit, "unknown error")}`)
  if (stashed.stash) {
    const popped = await git(ctx, root, ["stash", "pop"], "Возврат правок trunk", { quiet: true })
    if (!popped.ok) warnings.push(`trunk edits preserved in stash ${stashed.stash}; pop failed: ${failure(popped, "git stash pop failed")}`)
  }
  const report = rollbackReport(input, reset.ok, uncommit?.ok === true, stashed.stash)
  if (report.rolledBack) run.restorePreReview()
  return report
}
