// Auto-recovery at the start of a run.
//
// A crash (timeout 124, watchdog 125/143, OOM 137) leaves stale task worktrees
// and branches in the repo; the next run then starts on a dirty tree and gets
// false results. `recoverRun` checks the repository, discards stuck run
// worktrees/branches (never a live owner's work and never a landed branch that
// reconcile still needs), and records `repair: cleaned` in the run meta plus
// `events.jsonl`. Trunk uncommitted changes are reported, never destroyed.

import * as Lease from "@/nocowboy/workspace/lease"
import * as RunnerQueue from "../roadmap/runner-queue"
import { ensureExcluded, locateRoot } from "../roadmap/task-worktree-branch"
import { NOOP_LOG, failure, git, makeContext, type Ctx } from "../roadmap/task-worktree-git"
import type { WorktreeRunOptions } from "../roadmap/worktree-runner"
import { cleanupBranches, cleanupOrphanDirs, cleanupWorktrees, listTaskWorktrees } from "./cleanup"
import { parseStatus } from "../roadmap/task-worktree-status"
import {
  recordRepair,
  runEventsPath,
  runMetaPath,
  type RepairState,
  type RunRecoveryResult,
} from "./state"

export { readRunEvents, readRunMeta, runEventsPath, runMetaPath } from "./state"
export type { RepairState, RunRecoveryResult, RunRepairEvent } from "./state"

function result(root: string, repair: RepairState, fields: Partial<RunRecoveryResult> = {}): RunRecoveryResult {
  return {
    ok: true,
    cleaned: repair === "cleaned",
    repair,
    worktrees: [],
    branches: [],
    orphanDirs: [],
    trunkDirty: [],
    warnings: [],
    metaPath: runMetaPath(root),
    eventsPath: runEventsPath(root),
    ...fields,
  }
}

async function liveOwnerHolds(root: string): Promise<boolean> {
  const lease = await Lease.status(root)
  if (!lease.held || lease.ours) return false
  return Lease.ownerAlive(lease.owner) !== false
}

async function trunkDirtyPaths(ctx: Ctx, root: string, warnings: string[]): Promise<string[]> {
  const status = await git(ctx, root, ["status", "--porcelain", "--untracked-files=all"], "Проверка чистоты trunk", {
    quiet: true,
  })
  if (!status.ok) {
    warnings.push(failure(status, "git status failed"))
    return []
  }
  return parseStatus(status.stdout).map((entry) => entry.path)
}

export async function recoverRun(input: { root: string } & WorktreeRunOptions): Promise<RunRecoveryResult> {
  const provisional = makeContext(input.root, input, "run-recovery", NOOP_LOG)
  const located = await locateRoot(provisional, input.root)
  if (!located.ok) return { ...result(input.root, "none"), ok: false, error: located.error }
  const root = located.root
  const ctx = makeContext(root, input, "run-recovery", NOOP_LOG)
  await ensureExcluded(ctx, root)
  if (await liveOwnerHolds(root)) {
    return result(root, "skipped", { warnings: ["workspace lease is held by a live owner; recovery skipped"] })
  }
  const warnings: string[] = []
  const trunkDirty = await trunkDirtyPaths(ctx, root, warnings)
  const live = new Set(
    RunnerQueue.status(root)
      .claims.filter((claim) => claim.live)
      .map((claim) => claim.item),
  )
  // Expired claims/runner records are crash leftovers too; release them so the
  // next claim starts clean instead of waiting out the TTL.
  RunnerQueue.recover(root)
  const items = await listTaskWorktrees(ctx, root, warnings)
  const registered = new Set(items.map((item) => item.id))
  const removed = await cleanupWorktrees(ctx, root, items, live, warnings)
  const orphanDirs = await cleanupOrphanDirs(root, registered, live, warnings)
  const branchCleanup = await cleanupBranches(ctx, root, live, warnings)
  const branches = [...new Set([...removed.branches, ...branchCleanup])]
  const cleaned = removed.worktrees.length + branches.length + orphanDirs.length > 0
  if (!cleaned) {
    return result(root, "none", { trunkDirty, warnings })
  }
  recordRepair(root, {
    worktrees: removed.worktrees,
    branches,
    orphanDirs,
    trunkDirty,
    warnings,
  })
  return result(root, "cleaned", {
    worktrees: removed.worktrees,
    branches,
    orphanDirs,
    trunkDirty,
    warnings,
  })
}
