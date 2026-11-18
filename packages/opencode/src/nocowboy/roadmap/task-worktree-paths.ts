/**
 * Worktree paths, branch-base keys and the `git worktree list` reader.
 *
 * Kept apart from the runner so the finish stages and the pure readers can use
 * them without pulling the whole 3.8k-line module (and without an import cycle
 * at the module boundaries the graph audit checks).
 */

import path from "node:path"
import { TASK_BRANCH_PREFIX } from "./id"

/** Worktrees live here, relative to the repository root. */
export const WORKTREE_DIR = ".nocowboy/worktrees"

/** The git config key that records the branch a task worktree was based on. */
export const BASE_CONFIG_KEY = "nocowboyBase"

/**
 * The git config key that records the commit a task worktree branched from.
 *
 * The base BRANCH is not enough to prove a merge: after `merge --ff-only` the
 * base branch points at the task branch's tip, so `base..task` is empty even
 * for real merged work. The base COMMIT stays fixed and answers the only
 * question reconcile must not get wrong: did this branch ever carry a commit
 * of its own?
 */
export const BASE_SHA_CONFIG_KEY = "nocowboyBaseSha"

/**
 * The human-owned backlog: one folder, with the inbox at its root and the
 * harness-managed `working/` and `finished/` archives inside it.
 *
 * The direction is fixed: humans write the backlog, `docs/roadmap.json` is the
 * plan derived from it. Automation may append ideas and move a file along
 * inbox → working → finished, but a stage must never delete or rename one away
 * — a "docs consolidation" has no business destroying the user's research.
 */
export const HUMAN_BACKLOG_PATHS = ["docs/backlog"]

/** True for a file or directory inside the human-owned backlog. */
export function isHumanBacklogPath(file: string): boolean {
  const normalized = file.replace(/\\/g, "/").replace(/^\.\//, "")
  return HUMAN_BACKLOG_PATHS.some((entry) => normalized === entry || normalized.startsWith(entry + "/"))
}

export interface TaskWorktreeInfo {
  id: string
  /** Absolute path of the worktree directory. */
  directory: string
  /** Branch name (`task/<id>`). */
  branch: string
  /** The trunk branch the worktree was based on, when known. */
  base?: string
  /** Uncommitted/untracked files in the worktree, when its status is readable. */
  dirty?: string[]
  /** Commits on the task branch that are not in the current HEAD. */
  commits?: number
}

export function worktreePath(root: string, id: string): string {
  return path.join(root, WORKTREE_DIR, id)
}

/** True when `directory` is the task-worktree root itself (not a child). */
export function isTaskWorktreeRoot(root: string, directory: string): boolean {
  const base = path.join(root, WORKTREE_DIR)
  return path.resolve(directory) === path.resolve(base) || path.resolve(directory).startsWith(path.resolve(base) + path.sep)
}

/** One `git worktree list --porcelain` entry. */
export interface ListedWorktree {
  path: string
  branch?: string
  head?: string
  detached?: boolean
}

export function parseWorktreeList(text: string): ListedWorktree[] {
  const out: ListedWorktree[] = []
  for (const raw of text.split("\n")) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith("worktree ")) {
      out.push({ path: line.slice("worktree ".length).trim() })
      continue
    }
    const current = out[out.length - 1]
    if (!current) continue
    if (line.startsWith("branch ")) current.branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "")
    else if (line.startsWith("HEAD ")) current.head = line.slice("HEAD ".length).trim()
    else if (line === "detached") current.detached = true
  }
  return out
}

/** The task worktrees belonging to this repository. */
export function taskWorktrees(root: string, listed: ListedWorktree[]): TaskWorktreeInfo[] {
  const dir = path.join(root, WORKTREE_DIR)
  return listed
    .filter((entry) => entry.branch?.startsWith(TASK_BRANCH_PREFIX) === true)
    .filter((entry) => path.resolve(entry.path).startsWith(path.resolve(dir) + path.sep))
    .map((entry) => ({
      id: (entry.branch ?? "").slice(TASK_BRANCH_PREFIX.length),
      directory: path.resolve(entry.path),
      branch: entry.branch ?? "",
    }))
}
