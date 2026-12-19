// Git cleanup probes for run crash recovery: what is stuck, what is live work.
//
// The decision is conservative: a task branch that already landed in HEAD may
// be the only proof for `reconcile`, so it is kept; a branch owned by a live
// claim is never touched. Everything else — an unmerged task branch, a stuck
// worktree, an orphan directory from a kill between mkdir and `worktree add` —
// is discarded through the same abort path an operator uses.

import { existsSync, readdirSync } from "node:fs"
import path from "node:path"
import { TASK_BRANCH_PREFIX, normalizeID } from "../roadmap/id"
import { abort as abortTaskWorktree } from "../roadmap/task-worktree/abort"
import { baseShaFor } from "../roadmap/task-worktree-branch"
import { failure, git, type Ctx } from "../roadmap/task-worktree-git"
import { parseWorktreeList, taskWorktrees, type TaskWorktreeInfo } from "../roadmap/task-worktree-paths"

export interface TaskBranch {
  id: string
  branch: string
}

export async function listTaskWorktrees(ctx: Ctx, root: string, warnings: string[]): Promise<TaskWorktreeInfo[]> {
  const listed = await git(ctx, root, ["worktree", "list", "--porcelain"], "Список worktree", { quiet: true })
  if (!listed.ok) {
    warnings.push(failure(listed, "failed to list worktrees"))
    return []
  }
  return taskWorktrees(root, parseWorktreeList(listed.stdout))
}

export async function listTaskBranches(ctx: Ctx, root: string): Promise<TaskBranch[]> {
  const refs = await git(
    ctx,
    root,
    ["for-each-ref", "--format=%(refname:short)", `refs/heads/${TASK_BRANCH_PREFIX}`],
    "Список task-веток",
    { quiet: true },
  )
  if (!refs.ok) return []
  return refs.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((branch) => branch.startsWith(TASK_BRANCH_PREFIX))
    .map((branch) => ({ id: branch.slice(TASK_BRANCH_PREFIX.length), branch }))
}

/**
 * True = branch carries its own commit that is already in HEAD (landed work,
 * leave it for reconcile). False = safe to discard. Undefined = cannot prove.
 */
async function landedOnTrunk(ctx: Ctx, root: string, branch: string): Promise<boolean | undefined> {
  const ancestor = await git(ctx, root, ["merge-base", "--is-ancestor", branch, "HEAD"], "Проверка слияния ветки", {
    quiet: true,
  })
  if (!ancestor.ok) return false
  const base = await baseShaFor(ctx, root, branch)
  if (!base) return undefined
  const own = await git(ctx, root, ["rev-list", "--count", `${base}..${branch}`], "Коммиты ветки", { quiet: true })
  if (!own.ok) return undefined
  return Number(own.stdout.trim()) > 0
}

async function abortStuck(
  root: string,
  id: string,
  warnings: string[],
): Promise<{ ok: true; branch: string } | { ok: false }> {
  const result = await abortTaskWorktree({ root, id, reason: "stuck run worktree (crash recovery)", force: true })
  if (!result.ok) {
    warnings.push(`could not clean ${id}: ${result.error}`)
    return { ok: false }
  }
  warnings.push(...result.warnings.map((warning) => `${id}: ${warning}`))
  return { ok: true, branch: result.info.branch }
}

export async function cleanupWorktrees(
  ctx: Ctx,
  root: string,
  items: TaskWorktreeInfo[],
  live: Set<string>,
  warnings: string[],
): Promise<{ worktrees: string[]; branches: string[] }> {
  const worktrees: string[] = []
  const branches: string[] = []
  for (const item of items) {
    if (live.has(item.id)) continue
    const landed = await landedOnTrunk(ctx, root, item.branch)
    if (landed !== false) {
      warnings.push(
        landed === true
          ? `kept merged branch ${item.branch} for reconcile`
          : `kept branch ${item.branch}: cannot prove it is unmerged`,
      )
      continue
    }
    const aborted = await abortStuck(root, item.id, warnings)
    if (!aborted.ok) continue
    worktrees.push(item.id)
    branches.push(aborted.branch)
  }
  return { worktrees, branches }
}

export async function cleanupOrphanDirs(
  root: string,
  registered: Set<string>,
  live: Set<string>,
  warnings: string[],
): Promise<string[]> {
  const dir = path.join(root, ".nocowboy", "worktrees")
  if (!existsSync(dir)) return []
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .filter((name) => normalizeID(name) === name)
    .filter((name) => !registered.has(name) && !live.has(name))
    .sort()
  const removed: string[] = []
  for (const id of names) {
    const aborted = await abortStuck(root, id, warnings)
    if (aborted.ok) removed.push(id)
  }
  return removed
}

export async function cleanupBranches(
  ctx: Ctx,
  root: string,
  live: Set<string>,
  warnings: string[],
): Promise<string[]> {
  const deleted: string[] = []
  for (const { id, branch } of await listTaskBranches(ctx, root)) {
    if (live.has(id) || !id) continue
    const landed = await landedOnTrunk(ctx, root, branch)
    if (landed !== false) continue
    const result = await git(ctx, root, ["branch", "-D", branch], "Удаление ветки", { cleanup: true })
    if (result.ok) deleted.push(branch)
    else warnings.push(`could not delete branch ${branch}: ${failure(result, "git branch -D failed")}`)
  }
  return deleted
}
