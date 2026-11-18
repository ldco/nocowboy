// The git command plans the runner executes. They are pure: no filesystem, no
// process — the caller turns the steps into streamed commands.

import { BASE_CONFIG_KEY, BASE_SHA_CONFIG_KEY, taskWorktrees, worktreePath, type TaskWorktreeInfo } from "../task-worktree-paths"
import { taskBranch } from "../id"
import type { WorktreeStep } from "./api-types"

export function planCreate(input: {
  root: string
  id: string
  base: string
  /** Resolved commit the branch starts from; makes merge proof possible. */
  baseSha?: string
}): { info: TaskWorktreeInfo; steps: WorktreeStep[] } {
  const directory = worktreePath(input.root, input.id)
  const branch = taskBranch(input.id)
  return {
    info: { id: input.id, directory, branch, base: input.base },
    steps: [
      {
        cwd: "root",
        args: ["worktree", "add", "-b", branch, directory, input.base],
        description: `create worktree ${directory} on ${branch} from ${input.base}`,
      },
      {
        cwd: "root",
        args: ["config", `branch.${branch}.${BASE_CONFIG_KEY}`, input.base],
        description: `record base branch ${input.base}`,
      },
      ...(input.baseSha
        ? [
            {
              cwd: "root" as const,
              args: ["config", `branch.${branch}.${BASE_SHA_CONFIG_KEY}`, input.baseSha],
              description: `record base commit ${input.baseSha}`,
            },
          ]
        : []),
    ],
  }
}

/**
 * Steps after the worktree's pending work has been committed. The rebase target
 * is the trunk's *current* HEAD (the runner passes the SHA), not the recorded
 * base: another task may have merged while this one was working.
 */
export function planFinish(input: {
  root: string
  id: string
  rebaseOnto: string
}): { info: TaskWorktreeInfo; steps: WorktreeStep[] } {
  const directory = worktreePath(input.root, input.id)
  const branch = taskBranch(input.id)
  return {
    info: { id: input.id, directory, branch },
    steps: [
      { cwd: "worktree", args: ["rebase", input.rebaseOnto], description: `rebase ${branch} onto ${input.rebaseOnto}` },
      { cwd: "root", args: ["merge", "--ff-only", branch], description: `fast-forward merge ${branch}` },
      { cwd: "root", args: ["worktree", "remove", "--force", directory], description: `remove worktree ${directory}` },
      { cwd: "root", args: ["branch", "-d", branch], description: `delete branch ${branch}` },
    ],
  }
}

export function planAbort(input: { root: string; id: string }): WorktreeStep[] {
  const directory = worktreePath(input.root, input.id)
  const branch = taskBranch(input.id)
  return [
    { cwd: "root", args: ["worktree", "remove", "--force", directory], description: `remove worktree ${directory}` },
    { cwd: "root", args: ["branch", "-D", branch], description: `delete branch ${branch}` },
  ]
}

/** Re-export so the facade and this module agree on the type. */
export type { TaskWorktreeInfo }
export { taskWorktrees }
