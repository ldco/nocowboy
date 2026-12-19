// Isolated task worktrees — one branch and one directory per roadmap item.
//
// The roadmap conductor used to implement every item in the human's working
// tree: a half-finished stage leaked into the next one, and a broken stage could
// not be abandoned without touching the code the user was editing. This module
// gives each item its own git worktree and branch, so concurrent workers cannot
// overwrite each other and the trunk stays clean until a verified merge.
//
// Layout (inside the repository, but gitignored):
//
//   .nocowboy/worktrees/<item-id>      ← worktree directory
//   task/<item-id>                     ← branch, based on the trunk at start
//
// The base branch is recorded in git config (`branch.<name>.nocowboyBase`) for
// the same reason the sandbox orchestration records it: a branch created with
// `git worktree add -b` has no memory of where it came from, so merge-back would
// otherwise have to guess a base.
//
// Every command runs through `worktree-runner.ts`: asynchronous, streamed, with
// a hard timeout, a no-output watchdog and process-group cancellation. A merge
// must never freeze the TUI with no output.

import type { WorktreeRunOptions } from "./worktree-runner"
import type { StartInput, StartResult } from "./task-worktree/api-types"
import { start } from "./task-worktree/start"
import { finish } from "./task-worktree/finish-entry"
import { runQueue } from "./task-worktree/queue"
import type { FinishQueueInput, FinishQueueResult } from "./task-worktree/queue-types"

/** Files a roadmap stage may auto-commit (the human backlog is excluded). */
export { BUILTIN_COMMIT_PATHS as ROADMAP_DOC_PATHS } from "./metadata"
export { start, finish }
export { abort } from "./task-worktree/abort"
export { approve, review } from "./task-worktree/review"
export { humanBacklogGuard, status, trunkChanges } from "./task-worktree/status"
export { reconcile } from "./task-worktree/reconcile-entry"
export { recoverAndReconcile, recoverRun } from "../run/start"
export type { ReconcileResult } from "./task-worktree/reconcile"
export { planAbort, planCreate, planFinish } from "./task-worktree/plan"
export { featureSandboxRisk } from "./task-worktree/sandbox"
export type { AbortResult, ApproveResult, ReviewResult, StartInput, StartResult, WorktreeStep } from "./task-worktree/api-types"
export type { FinishQueueInput, QueueFailureReport, FinishQueueResult } from "./task-worktree/queue-types"
export { currentReview } from "./task-worktree/review-gate"
export { TASK_BRANCH_PREFIX, normalizeID, taskBranch } from "./id"
export {
  BASE_CONFIG_KEY,
  BASE_SHA_CONFIG_KEY,
  HUMAN_BACKLOG_PATHS,
  WORKTREE_DIR,
  isHumanBacklogPath,
  isTaskWorktreeRoot,
  parseWorktreeList,
  taskWorktrees,
  worktreePath,
  type ListedWorktree,
  type TaskWorktreeInfo,
} from "./task-worktree-paths"
export { classifyTrunkChanges, humanBacklogDestroyed, isRoadmapDocPath, parseNameStatus, parseStatus } from "./task-worktree-status"
export type { StatusEntry } from "./task-worktree-status"
export { conflictsFromOutput, evaluateMergeAudit } from "./task-worktree-merge-audit"
export type { AuditCheck, MergeAudit } from "./task-worktree-merge-audit"
export type { GitResult } from "./task-worktree-git"

/**
 * Finish a batch as a merge queue.
 *
 * One id is delegated to `finish` unchanged — the queue must not alter the
 * single-branch behaviour every existing caller depends on. Several ids are
 * verified as one rebase stack; a red stack is bisected to the minimal failing
 * branch, the green branches merge in queue order, and the failing one is
 * reported as `FAIL <id>` with the verifier's output.
 */
export async function finishQueue(input: FinishQueueInput): Promise<FinishQueueResult> {
  return runQueue(input, finish)
}

/** Idempotent alias used by the harness before it resumes a roadmap stage. */
export async function ensure(input: StartInput & WorktreeRunOptions): Promise<StartResult> {
  return start(input)
}
