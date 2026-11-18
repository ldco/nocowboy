/**
 * Finish preflight: resolve the target worktree and refuse a finish that must
 * not start (wrong trunk branch, destroyed backlog, refused sandbox).
 *
 * Nothing is written here. Every refusal leaves the worktree, the branch and
 * the trunk exactly as they were.
 */

import path from "node:path"
import { normalizeID, taskBranch } from "./id"
import { baseFor, currentBranch, locateRoot } from "./task-worktree-branch"
import { failure, git, makeContext } from "./task-worktree-git"
import { parseWorktreeList, taskWorktrees, worktreePath } from "./task-worktree-paths"
import type { FinishBase, FinishDeps, FinishInput, FinishResult, FinishTarget } from "./task-worktree-finish-types"

type TargetResult = { ok: true; target: FinishTarget } | { ok: false; result: FinishResult }

/** Locate the repository, the item's worktree and the branch it was based on. */
export async function resolveTarget(input: FinishInput): Promise<TargetResult> {
  const id = normalizeID(input.id)
  if (!id) return { ok: false, result: { ok: false, error: `invalid task id: ${JSON.stringify(input.id)}` } }
  const provisional = makeContext(input.root, input, id)
  const located = await locateRoot(provisional, input.root)
  if (!located.ok) return { ok: false, result: { ok: false, error: located.error, logPath: provisional.log.path } }
  const root = located.root
  const ctx = makeContext(root, input, id)
  const logPath = ctx.log.path
  const branch = taskBranch(id)
  const directory = worktreePath(root, id)
  const listed = await git(ctx, root, ["worktree", "list", "--porcelain"], "Поиск worktree", { quiet: true })
  if (!listed.ok) {
    return {
      ok: false,
      result: {
        ok: false,
        error: failure(listed, "failed to list worktrees"),
        logPath,
        cancelled: listed.cancelled || input.signal?.aborted === true,
        timedOut: listed.timedOut,
      },
    }
  }
  const entry = taskWorktrees(root, parseWorktreeList(listed.stdout)).find((item) => item.id === id)
  if (!entry) {
    return { ok: false, result: { ok: false, error: `no worktree for "${id}" (${directory}); start it before finishing`, logPath } }
  }
  const recorded = await baseFor(ctx, root, branch)
  const branchNow = await currentBranch(ctx, root)
  if (recorded && branchNow !== recorded) {
    return {
      ok: false,
      result: {
        ok: false,
        error: `the main workspace is on "${branchNow ?? "detached HEAD"}", but the task was based on "${recorded}". Switch back to "${recorded}" before finishing.`,
        logPath,
      },
    }
  }
  return {
    ok: true,
    target: {
      input,
      root,
      ctx,
      id,
      branch,
      directory,
      logPath,
      roadmapPath: path.join(root, "docs", "roadmap.json"),
      warnings: [],
    },
  }
}

/**
 * The two pre-commit refusals: the human backlog is input, and the sandbox
 * policy must accept the merge. Both report `worktreeKept` on refusal.
 */
export async function preflight(
  target: FinishTarget,
  deps: FinishDeps,
): Promise<{ ok: true; run: FinishBase } | { ok: false; result: FinishResult }> {
  const { ctx, directory, logPath, input, root, id } = target
  const backlogGuard = await deps.humanBacklogGuard(ctx, directory, await baseFor(ctx, root, taskBranch(id)))
  if (!backlogGuard.ok) {
    const aborted = input.signal?.aborted === true
    return {
      ok: false,
      result: {
        ok: false,
        error: aborted ? "Операция отменена пользователем. Worktree и ветка сохранены; trunk не изменён." : backlogGuard.error,
        logPath,
        ...(aborted ? { cancelled: true, worktreeKept: true } : {}),
      },
    }
  }
  const sandbox = deps.resolveSandboxForFinish({
    root,
    id,
    ...(input.sandbox ? { sandbox: input.sandbox } : {}),
    ...(input.env ? { env: input.env } : {}),
  })
  if (!sandbox.ok) {
    return {
      ok: false,
      result: { ok: false, error: `sandbox policy refused the merge of "${id}": ${sandbox.error}`, logPath, worktreeKept: true },
    }
  }
  target.warnings.push(...sandbox.warnings)
  return { ok: true, run: { ...target, sandbox } }
}

/**
 * The whole preflight phase: locate the target, then run the two refusals.
 * Kept as one step so the pipeline reads as phases, not as guards.
 */
export async function prepareFinish(
  input: FinishInput,
  deps: FinishDeps,
): Promise<{ ok: true; run: FinishBase } | { ok: false; result: FinishResult }> {
  const target = await resolveTarget(input)
  if (!target.ok) return { ok: false, result: target.result }
  return preflight(target.target, deps)
}

