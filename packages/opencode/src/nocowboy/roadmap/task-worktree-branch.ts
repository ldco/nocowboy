/**
 * Branch and repository probes: where the trunk is, which branch is checked
 * out, and the recorded base of a task branch.
 *
 * These are read-mostly git calls shared by start, finish and reconcile, kept
 * out of the runner module so each stage imports only what it uses.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { HARNESS_RUNTIME_DIRS } from "./metadata"
import { BASE_CONFIG_KEY, BASE_SHA_CONFIG_KEY } from "./task-worktree-paths"
import { failure, git, type Ctx } from "./task-worktree-git"

/** Resolve the repository root and refuse a linked worktree as the operator. */
export async function locateRoot(
  ctx: Ctx,
  root: string,
): Promise<{ ok: true; root: string } | { ok: false; error: string }> {
  const top = await git(ctx, root, ["rev-parse", "--show-toplevel"], "rev-parse", { quiet: true })
  if (!top.ok) return { ok: false, error: `not a git repository: ${failure(top, root)}` }
  const repo = path.resolve(top.stdout.trim())
  const gitDir = await git(ctx, repo, ["rev-parse", "--absolute-git-dir"], "rev-parse", { quiet: true })
  const common = await git(ctx, repo, ["rev-parse", "--git-common-dir"], "rev-parse", { quiet: true })
  if (!gitDir.ok || !common.ok) return { ok: true, root: repo }
  const commonAbs = path.resolve(repo, common.stdout.trim())
  if (path.resolve(gitDir.stdout.trim()) !== commonAbs) {
    return {
      ok: false,
      error: `run this from the primary worktree (${repo}), not from a linked worktree`,
    }
  }
  return { ok: true, root: repo }
}

export async function currentBranch(ctx: Ctx, root: string): Promise<string | undefined> {
  const result = await git(ctx, root, ["rev-parse", "--abbrev-ref", "HEAD"], "rev-parse", { quiet: true })
  if (!result.ok) return undefined
  const branch = result.stdout.trim()
  return branch && branch !== "HEAD" ? branch : undefined
}

export async function branchExists(ctx: Ctx, root: string, branch: string): Promise<boolean> {
  const result = await git(ctx, root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], "show-ref", { quiet: true })
  return result.ok
}

export async function baseFor(ctx: Ctx, root: string, branch: string): Promise<string | undefined> {
  const result = await git(ctx, root, ["config", "--get", `branch.${branch}.${BASE_CONFIG_KEY}`], "config", { quiet: true })
  return result.ok && result.stdout.trim() ? result.stdout.trim() : undefined
}

/**
 * The commit the task branch was created from.
 *
 * New branches record it in git config. Branches created by older builds carry
 * only the base branch name, whose tip moves after a fast-forward merge — so
 * fall back to the oldest reflog entry, which is the commit the branch was
 * created at. If even that is unavailable, return `undefined`: reconcile then
 * leaves the branch alone, because a missed repair is recoverable while a
 * false merge is not.
 */
export async function baseShaFor(ctx: Ctx, root: string, branch: string): Promise<string | undefined> {
  const recorded = await git(ctx, root, ["config", "--get", `branch.${branch}.${BASE_SHA_CONFIG_KEY}`], "config", { quiet: true })
  if (recorded.ok && recorded.stdout.trim()) return recorded.stdout.trim()
  // Worktrees created by older builds recorded only the base branch name.
  // The branch reflog keeps the commit the branch was created at as its
  // oldest entry, so recover the branch point from there instead of guessing.
  const log = await git(ctx, root, ["reflog", "show", "--format=%H", branch], "История ветки", { quiet: true })
  if (!log.ok) return undefined
  const oldest = log.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1)
  if (!oldest) return undefined
  const verified = await git(ctx, root, ["rev-parse", "--verify", `${oldest}^{commit}`], "Проверка базового коммита", { quiet: true })
  return verified.ok && verified.stdout.trim() ? verified.stdout.trim() : undefined
}

/**
 * Keep every harness runtime directory out of `git status` without editing a
 * tracked file. The exclude lives in `<git-common-dir>/info/exclude`, so it is
 * local to the clone and never becomes trunk drift itself (ADR-018). The list is
 * narrow on purpose: `.nocowboy/` also holds real project files.
 */
export async function ensureExcluded(ctx: Ctx, root: string): Promise<void> {
  const entries: string[] = []
  for (const dir of HARNESS_RUNTIME_DIRS) {
    const probe = await git(ctx, root, ["check-ignore", "-q", `${dir}/`], "check-ignore", { quiet: true })
    if (!probe.ok) entries.push(dir)
  }
  if (entries.length === 0) return
  const exclude = await git(ctx, root, ["rev-parse", "--git-path", "info/exclude"], "rev-parse", { quiet: true })
  if (!exclude.ok) return
  const file = path.resolve(root, exclude.stdout.trim())
  mkdirSync(path.dirname(file), { recursive: true })
  const current = existsSync(file) ? readFileSync(file, "utf-8") : ""
  const lines = current.split("\n").map((line) => line.trim())
  const additions = entries
    .map((dir) => `/${dir}/`)
    .filter((entry) => !lines.includes(entry) && !lines.includes(entry.slice(1)))
  if (additions.length === 0) return
  writeFileSync(file, `${current}${current.endsWith("\n") || current === "" ? "" : "\n"}${additions.join("\n")}\n`)
}
