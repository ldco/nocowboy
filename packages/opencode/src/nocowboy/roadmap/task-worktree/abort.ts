// Abandoning a stage: remove the worktree and branch, but never silently
// destroy staged work.

import { existsSync, rmSync } from "node:fs"
import { parseWorktreeList, taskWorktrees, worktreePath, type TaskWorktreeInfo } from "../task-worktree-paths"
import { locateRoot } from "../task-worktree-branch"
import { failure, git, makeContext, type Ctx } from "../task-worktree-git"
import { parseStatus } from "../task-worktree-status"
import { normalizeID, taskBranch } from "../id"
import { clearApproval, clearWorkerSession } from "../worker-session"
import { clearSandboxRecord } from "@/nocowboy/sandbox/store"
import { cleanupEnvironmentForItem } from "@/nocowboy/governor/environment"
import type { WorktreeRunOptions } from "../worktree-runner"
import type { AbortResult } from "./api-types"
import { planAbort } from "./plan"

type AbortInput = { root: string; id: string; reason?: string; force?: boolean } & WorktreeRunOptions

/** Whether git knows this worktree; `undefined` when the list is unreadable. */
async function isRegistered(ctx: Ctx, root: string, id: string): Promise<boolean | undefined> {
  const listed = await git(ctx, root, ["worktree", "list", "--porcelain"], "Список worktree", { quiet: true })
  if (!listed.ok) return undefined
  return taskWorktrees(root, parseWorktreeList(listed.stdout)).some((item) => item.id === id)
}

/**
 * Never silently destroy work someone prepared for a commit. The 2026-11-14
 * incident: a `git add`-ed stage was wiped by a force removal before anyone
 * noticed. Unstaged edits are reported (abort is still a discard); a STAGED
 * change needs an explicit `force`.
 */
async function guardStaged(
  ctx: Ctx,
  info: TaskWorktreeInfo,
  force: boolean,
): Promise<{ ok: true; warnings: string[] } | { ok: false; error: string }> {
  const dirty = await git(ctx, info.directory, ["status", "--porcelain"], "Проверка незакоммиченных изменений", {
    quiet: true,
    cleanup: true,
  })
  if (!dirty.ok) return { ok: true, warnings: [`could not inspect uncommitted changes before aborting: ${failure(dirty, "git status failed")}`] }
  const entries = parseStatus(dirty.stdout)
  const staged = entries.filter((entry) => entry.code[0] !== " " && entry.code[0] !== "?")
  if (staged.length > 0 && !force) {
    return {
      ok: false,
      error: [
        `worktree "${info.directory}" has ${staged.length} staged change(s): ${staged.slice(0, 8).map((entry) => entry.path).join(", ")}`,
        "Commit them (or pass force=true to discard them deliberately) before aborting.",
      ].join("\n"),
    }
  }
  if (entries.length === 0) return { ok: true, warnings: [] }
  return {
    ok: true,
    warnings: [`discarded uncommitted changes in ${info.directory}: ${entries.slice(0, 10).map((entry) => entry.path).join(", ")}`],
  }
}

/** Run the removal plan; a missing worktree/branch is already the desired state. */
async function removePlanned(ctx: Ctx, root: string, id: string): Promise<{ warnings: string[]; cancelled: boolean }> {
  const warnings: string[] = []
  for (const step of planAbort({ root, id })) {
    const result = await git(ctx, root, step.args, step.args[0] === "worktree" ? "Удаление worktree" : "Удаление ветки", {
      cleanup: true,
    })
    if (result.ok) continue
    if (result.cancelled || result.timedOut) {
      warnings.push(`операция прервана (${result.kind === "timeout" ? "таймаут" : "отмена"}): ${step.description}`)
      return { warnings, cancelled: true }
    }
    const text = `${result.stdout}\n${result.stderr}`
    if (/not a working tree|No such file or directory|not found/i.test(text)) continue
    if (step.args[0] === "branch" && /branch .* not found/i.test(text)) continue
    warnings.push(`${step.description}: ${failure(result, "git failed")}`)
  }
  return { warnings, cancelled: false }
}

export async function abortInternal(input: AbortInput): Promise<AbortResult> {
  const id = normalizeID(input.id)
  if (!id) return { ok: false, error: `invalid task id: ${JSON.stringify(input.id)}` }
  const provisional = makeContext(input.root, input, id)
  const located = await locateRoot(provisional, input.root)
  if (!located.ok) return { ok: false, error: located.error, logPath: provisional.log.path }
  const root = located.root
  const ctx = makeContext(root, input, id)
  const info: TaskWorktreeInfo = { id, directory: worktreePath(root, id), branch: taskBranch(id) }
  const warnings: string[] = []
  const registered = (await isRegistered(ctx, root, id)) ?? true
  if (!registered && existsSync(info.directory)) {
    // Crash between mkdir and `git worktree add` leaves a directory git does
    // not know about; `worktree remove` cannot clean it, so remove it directly.
    rmSync(info.directory, { recursive: true, force: true })
  }
  if (registered && existsSync(info.directory)) {
    const guarded = await guardStaged(ctx, info, input.force === true)
    if (!guarded.ok) return { ok: false, error: guarded.error, logPath: ctx.log.path }
    warnings.push(...guarded.warnings)
  }
  const removed = await removePlanned(ctx, root, id)
  warnings.push(...removed.warnings)
  if (removed.cancelled) return { ok: true, info, warnings, logPath: ctx.log.path, cancelled: true }
  clearWorkerSession(root, input.id)
  clearApproval(root, input.id)
  const clearedSandbox = clearSandboxRecord(root, input.id)
  if (!clearedSandbox.ok) warnings.push(clearedSandbox.error)
  return { ok: true, info, warnings, logPath: ctx.log.path }
}

export async function abort(input: AbortInput): Promise<AbortResult> {
  const item = normalizeID(input.id)
  let result: AbortResult
  try {
    result = await abortInternal(input)
  } finally {
    if (item) cleanupEnvironmentForItem(item)
  }
  if (result.ok && !result.cancelled) {
    input.metrics?.complete({
      item: result.info.id,
      status: "abandoned",
      blockedReason: input.reason ?? "aborted before merge",
    })
  }
  return result
}
