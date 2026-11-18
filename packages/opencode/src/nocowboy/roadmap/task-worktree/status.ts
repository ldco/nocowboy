// Operator-facing status: where each worktree stands, the trunk's uncommitted
// state, and the guard that refuses a stage which destroys the human backlog.

import { makeContext, NOOP_LOG, failure, git, type Ctx } from "../task-worktree-git"
import { baseFor, locateRoot } from "../task-worktree-branch"
import { parseWorktreeList, taskWorktrees, type TaskWorktreeInfo } from "../task-worktree-paths"
import { classifyTrunkChanges, humanBacklogDestroyed, parseNameStatus, parseStatus } from "../task-worktree-status"
import { isCommittableTrunkPath } from "../metadata"
import type { WorktreeRunOptions } from "../worktree-runner"
import { reconcile } from "./reconcile-entry"

export async function status(
  input: { root: string } & WorktreeRunOptions,
): Promise<
  | {
      ok: true
      items: TaskWorktreeInfo[]
      unrecorded: string[]
      repaired: string[]
      reverted: string[]
      proven: string[]
      warnings: string[]
    }
  | { ok: false; error: string }
> {
  const provisional = makeContext(input.root, input, "status", NOOP_LOG)
  const located = await locateRoot(provisional, input.root)
  if (!located.ok) return { ok: false, error: located.error }
  const root = located.root
  const ctx = makeContext(root, input, "status", NOOP_LOG)
  const listed = await git(ctx, root, ["worktree", "list", "--porcelain"], "Список worktree", { quiet: true })
  if (!listed.ok) return { ok: false, error: failure(listed, "failed to list worktrees") }
  const items: TaskWorktreeInfo[] = []
  for (const item of taskWorktrees(root, parseWorktreeList(listed.stdout))) {
    // "Where did the previous process stop" needs the worktree's own state,
    // not just its existence: uncommitted files are progress to continue, and
    // branch commits are work that still has to be reviewed and merged.
    const dirty = await git(ctx, item.directory, ["status", "--porcelain", "--untracked-files=all"], "Состояние worktree", {
      quiet: true,
    })
    const ahead = await git(ctx, root, ["rev-list", "--count", `HEAD..${item.branch}`], "Коммиты ветки", { quiet: true })
    items.push({
      ...item,
      base: await baseFor(ctx, root, item.branch),
      ...(dirty.ok ? { dirty: parseStatus(dirty.stdout).map((entry) => entry.path) } : {}),
      ...(ahead.ok ? { commits: Number(ahead.stdout.trim()) } : {}),
    })
  }
  // `status` is the operator's health check: repair by default so a crashed
  // finish cannot stay merged-but-unrecorded. The repair is deterministic and
  // never promotes to done.
  const reconciled = await reconcile({ ...input, root, repair: true })
  return {
    ok: true,
    items,
    unrecorded: reconciled.unrecorded,
    repaired: reconciled.repaired,
    reverted: reconciled.reverted,
    proven: reconciled.proven,
    warnings: reconciled.warnings,
  }
}

/** The trunk's uncommitted changes outside roadmap metadata. */
export async function trunkChanges(
  root: string,
  options: WorktreeRunOptions = {},
): Promise<{ ok: true; blocked: string[] } | { ok: false; error: string }> {
  const ctx = makeContext(root, options, "status", NOOP_LOG)
  const statusResult = await git(ctx, root, ["status", "--porcelain", "--untracked-files=all"], "Состояние trunk", { quiet: true })
  if (!statusResult.ok) return { ok: false, error: failure(statusResult, "failed to read trunk status") }
  return {
    ok: true,
    blocked: classifyTrunkChanges(parseStatus(statusResult.stdout), (file) => isCommittableTrunkPath(file, options.roadmap)).blocked.map(
      (entry) => entry.path,
    ),
  }
}

/**
 * Refuse to finish a stage that deletes or archives the human backlog. Both the
 * worktree's pending changes and the commits already on the task branch are
 * checked, so a deletion cannot slip in either before or during `finish`.
 */
export async function humanBacklogGuard(
  ctx: Ctx,
  directory: string,
  base: string | undefined,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const pending = await git(ctx, directory, ["status", "--porcelain", "--untracked-files=all"], "Проверка backlog", { quiet: true })
  if (!pending.ok) return { ok: false, error: failure(pending, "failed to read worktree status") }
  const violations = humanBacklogDestroyed(parseStatus(pending.stdout))

  if (base) {
    // Three-dot, not two: `base HEAD` would also show files the TRUNK added
    // after the branch was created, and a new human backlog file landing in
    // the trunk mid-stage would look like the stage deleted it.
    const diff = await git(ctx, directory, ["diff", "--name-status", `${base}...HEAD`], "Проверка backlog", { quiet: true })
    if (diff.ok) violations.push(...humanBacklogDestroyed(parseNameStatus(diff.stdout)))
  }

  if (violations.length === 0) return { ok: true }
  return {
    ok: false,
    error: [
      "refusing to finish: this stage deletes or archives human-owned backlog files.",
      ...violations.map((entry) => `  ${entry.code} ${entry.from ? `${entry.from} -> ${entry.path}` : entry.path}`),
      "",
      "`docs/backlog/` is input. `docs/roadmap.json` is the plan",
      "that comes AFTER them — never their source. Restore the files and finish again.",
      "Nothing was committed.",
    ].join("\n"),
  }
}

