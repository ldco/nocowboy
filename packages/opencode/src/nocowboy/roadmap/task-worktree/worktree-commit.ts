import { failure, git, type Ctx } from "../task-worktree-git"

/** Commit the worktree's pending work; shared by finish and the merge queue. */
export async function commitWorktree(
  ctx: Ctx,
  directory: string,
  id: string,
  message?: string,
): Promise<{ ok: true; committed: boolean } | { ok: false; error: string; cancelled?: boolean; timedOut?: boolean }> {
  const status = await git(ctx, directory, ["status", "--porcelain", "--untracked-files=all"], "Состояние worktree", { quiet: true })
  if (!status.ok) {
    return { ok: false, error: failure(status, "failed to read worktree status"), cancelled: status.cancelled, timedOut: status.timedOut }
  }
  if (!status.stdout) return { ok: true, committed: false }
  const add = await git(ctx, directory, ["add", "-A"], "Подготовка изменений")
  if (!add.ok) {
    return { ok: false, error: failure(add, "failed to stage task work"), cancelled: add.cancelled, timedOut: add.timedOut }
  }
  // `--no-verify`: the repository pre-commit chain (typecheck, ratchet, i18n
  // tests, roadmap verify) is exactly the silent multi-minute block users
  // experienced. `verify` below is the explicit, streamed, timed gate, and the
  // post-merge audit verifies the result.
  const commitMessage = message?.trim() || `task(${id}): apply roadmap stage`
  const commit = await git(ctx, directory, ["commit", "--no-verify", "-m", commitMessage], "Коммит работы stage")
  if (!commit.ok) {
    return { ok: false, error: failure(commit, "failed to commit task work"), cancelled: commit.cancelled, timedOut: commit.timedOut }
  }
  return { ok: true, committed: true }
}

/**
 * The finish gate: the ticket must have gone through its own review, and the
 * reviewer's structured verdict must still describe the current tree. in_review
 * is written by worktree(action="review") before the reviewer runs; merged is
 * only a retry after a crash that landed the merge. Finishing a planned or
 * in_progress ticket would merge code nobody reviewed.
 */

/** Abort a rebase or merge left running by a killed git process. */
export async function recoverInterrupted(ctx: Ctx, directory: string, wasRebase: boolean): Promise<string[]> {
  const warnings: string[] = []
  // Recovery must not inherit the aborted signal or the UI callback: it runs
  // precisely because the user cancelled.
  const recovery: Ctx = { ...ctx, signal: undefined, onProgress: undefined }
  ctx.log.write("[recovery] cleaning up an interrupted git operation")

  if (wasRebase) {
    const aborted = await git(recovery, directory, ["rebase", "--abort"], "Отмена незавершённого rebase", { quiet: true, timeoutMs: 15_000 })
    if (!aborted.ok && !/no rebase in progress|no rebase/i.test(`${aborted.stdout}\n${aborted.stderr}`)) {
      warnings.push(`не удалось отменить незавершённый rebase: ${failure(aborted, "unknown error")}`)
    }
  } else {
    const merging = await git(recovery, directory, ["rev-parse", "-q", "--verify", "MERGE_HEAD"], "Проверка MERGE_HEAD", {
      quiet: true,
      timeoutMs: 15_000,
    })
    if (merging.ok) {
      const aborted = await git(recovery, directory, ["merge", "--abort"], "Отмена незавершённого merge", { quiet: true, timeoutMs: 15_000 })
      if (!aborted.ok) warnings.push(`не удалось отменить незавершённый merge: ${failure(aborted, "unknown error")}`)
    }
  }
  return warnings
}

