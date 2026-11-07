// `nocowboy roadmap work <id>` — the CLI entry point for starting one roadmap
// item. It is deliberately one call into `task-worktree.start`, which owns the
// worktree and also links the item's single NUTAUSIK task. A repeated command
// therefore re-attaches the worktree and returns the existing task.

import { start, type StartInput, type StartResult } from "./task-worktree"
import type { WorktreeRunOptions } from "./worktree-runner"

export type RoadmapWorkInput = StartInput & WorktreeRunOptions

export function roadmapWork(input: RoadmapWorkInput): Promise<StartResult> {
  return start(input)
}
