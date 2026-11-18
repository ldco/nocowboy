import type { TaskWorktreeInfo } from "@/nocowboy/roadmap/task-worktree"
import { batchWidth } from "./width"

export function isolationInstruction(input: {
  enabled: boolean
  parallel: number
  inProgress: string[]
  worktrees: TaskWorktreeInfo[]
  error?: string
  /** Uncommitted trunk changes outside roadmap metadata. */
  dirty?: string[]
  /** The session already runs inside an isolated task worktree. */
  inside?: boolean
  /** Whole-roadmap audit is pending: in-flight items may finish, no new work. */
  auditDue?: boolean
}): string {
  if (!input.enabled) {
    return [
      "ISOLATION OFF (--no-isolate): implement in the current workspace.",
      "Keep the roadmap gate unchanged: implement → worktree review → reviewer → worktree finish (merged) → completion-audit → done.",
      "Parallel batches need one worktree per item, so without isolation this run is sequential.",
    ].join("\n")
  }
  if (input.inside) {
    return [
      "This session already runs inside an isolated task worktree.",
      "Work here; do not create a nested worktree. Finish the item from the primary worktree (worktree finish refuses a linked worktree).",
    ].join("\n")
  }
  if (input.error) {
    return [
      `ISOLATED WORKTREE UNAVAILABLE: ${input.error}`,
      "Do not fake isolation. Work in the current workspace for this stage and record the reason in the task log.",
    ].join("\n")
  }
  if (input.worktrees.length === 0) {
    const width = batchWidth(input.parallel)
    return width > 1
      ? `ISOLATED WORKTREES: none prepared yet. Start up to ${width} independent items; call worktree(action="start", id="<item>") for each and dispatch all their workers in ONE assistant message.`
      : "ISOLATED WORKTREES: none prepared yet. Start the next item; the harness will provision it on the next continuation."
  }
  const width = batchWidth(input.parallel)
  const lines = ["ISOLATED TASK WORKTREES (mandatory):"]
  for (const item of input.worktrees) {
    lines.push(`- ${item.id}: directory="${item.directory}" branch="${item.branch}"${item.base ? ` base="${item.base}"` : ""}`)
  }
  if (input.dirty && input.dirty.length > 0) {
    lines.push(
      `WARNING: the main workspace has uncommitted changes outside roadmap metadata: ${input.dirty.slice(0, 12).join(", ")}${input.dirty.length > 12 ? ", …" : ""}.`,
      "finish refuses to merge over them, and they may be the human's own uncommitted work.",
      "Do NOT move, stash, revert or commit changes you did not make yourself. If YOU created edits in the trunk by mistake, move only those into the item worktree. Otherwise stop and report the blocking files so the human can commit or stash them.",
    )
  }
  lines.push(
    'Pass the item directory to BOTH subagents: task(subagent_type: "worker", directory: "<dir>", ...) and the same for reviewer.',
    "A worker without `directory` edits the human's working tree — that is a failed stage, not isolation.",
    `Call worktree(action="review", id="<item>") before the reviewer runs. After it passes, call worktree(action="approve", id="<item>"); the harness runs finish and moves the item to merged, never done.`,
    'If an auto-finish reports a rebase conflict, resolve it inside the worktree and call approve again (then finish manually if needed). If the item is blocked/abandoned, call worktree(action="abort", id="<item>").',
    input.auditDue
      ? [
          "COMPLETION AUDIT IS PENDING: do not start new items or worktrees. These items are already in flight; the harness audits the whole roadmap over all their merges.",
          "Review the existing worker results now (one reviewer call per item in ONE message). Re-run a worker only for an item that has no completed worker yet — never launch a second worker for work that already ran. Then approve the items one at a time in roadmap order; the harness finishes and merges them.",
        ].join("\n")
      : width > 1
        ? [
            `SLOT POOL (width ${width}): launch one worker per item listed above in ONE assistant message. Task calls in the same message run concurrently — launching one worker, waiting for its report, and only then launching the next makes the run sequential and wastes the width.`,
            `Review each item as soon as its worker finishes — never wait for the whole pool. When several are ready, issue their reviewer calls in one message; each item's verdict and merge are independent. A merged item frees its slot and the harness claims the next ready item in roadmap order: start only the items the continuation names. Per-item review is not an integration review: depends_on, the merge queue and completion-audit are the cross-item protection.`,
          ].join("\n")
        : "Sequential run: approve this item so the harness finishes and merges it before starting the next one.",
  )
  return lines.join("\n")
}
