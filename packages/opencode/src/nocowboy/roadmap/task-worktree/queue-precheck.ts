import { existsSync } from "node:fs"
import type { BatchReviewItem } from "@/nocowboy/audit/batch-review"
import type { BatchReviewGate } from "@/nocowboy/audit/batch-review/production"
import { readRoadmapMerged } from "../archive"
import { stackVerifyCommands, type StackVerifyResolution } from "../merge-queue"
import { baseFor, currentBranch, locateRoot } from "../task-worktree-branch"
import { NOOP_LOG, makeContext, type Ctx } from "../task-worktree-git"
import { worktreePath } from "../task-worktree-paths"
import type { WorktreeRunOptions } from "../worktree-runner"
import { taskBranch } from "../id"
import { finishGate } from "./review-gate"
import { queueBatchItems } from "./queue-items"
import { queueItemChanges } from "./queue-changes"
import { queueTouchMap } from "./queue-touch"
import type { TouchMap } from "../touch-map"

export interface QueueRoot {
  root: string
  ctx: Ctx
  logPath: string
}

/** Locate the trunk and open the run context the whole queue shares. */
export async function openQueueRoot(
  inputRoot: string,
  options: WorktreeRunOptions,
): Promise<{ ok: true; queue: QueueRoot } | { ok: false; error: string }> {
  const provisional = makeContext(inputRoot, options, "merge-queue", NOOP_LOG)
  const located = await locateRoot(provisional, inputRoot)
  if (!located.ok) return { ok: false, error: located.error }
  const ctx = makeContext(located.root, options, "merge-queue")
  return { ok: true, queue: { root: located.root, ctx, logPath: ctx.log.path } }
}

/**
 * Refuse the queue before any git work when an item cannot be merged: the
 * trunk must be on the base the item was created from, the worktree must still
 * exist, and the item must have passed its own review.
 */
export async function validateQueuedItems(
  queue: QueueRoot,
  ids: string[],
): Promise<{ error: string; worktreeKept?: boolean } | undefined> {
  const branchNow = await currentBranch(queue.ctx, queue.root)
  for (const id of ids) {
    const recorded = await baseFor(queue.ctx, queue.root, taskBranch(id))
    if (recorded && branchNow !== recorded) {
      return {
        error: `the main workspace is on "${branchNow ?? "detached HEAD"}", but "${id}" was based on "${recorded}". Switch back to "${recorded}" before running the queue.`,
      }
    }
    if (!existsSync(worktreePath(queue.root, id))) {
      return { error: `no worktree for "${id}" (${worktreePath(queue.root, id)}); start it before queuing` }
    }
    const gate = finishGate(queue.root, id)
    if (!gate.ok) return { error: gate.error, worktreeKept: true }
  }
  return undefined
}

/**
 * The stack gate is the items' OWN verify directives, not a caller argument.
 * An item with no runnable proof, or a batch whose resolved list is empty, is
 * refused with the trunk, worktrees and branches untouched.
 */
export function stackGate(
  root: string,
  ids: string[],
  commands: string[] | undefined,
): { ok: true; resolution: StackVerifyResolution } | { ok: false; error: string } {
  const roadmap = readRoadmapMerged(root)
  const features = new Map<string, unknown>()
  for (const feature of roadmap.data?.features ?? []) {
    if (feature && typeof feature.id === "string") features.set(feature.id, feature)
  }
  const resolved = stackVerifyCommands({ ids, features, ...(commands ? { override: commands } : {}) })
  return resolved.ok ? { ok: true, resolution: resolved } : { ok: false, error: resolved.error }
}

/**
 * The deterministic precheck before touching the stack: every item's changed
 * paths (git diff) plus their one-hop import neighbours, and — when a semantic
 * gate is configured — the combined-diff items it reviews. A diff that cannot
 * be read is a hard error, never a silently unreviewed stack.
 */
export async function batchInputs(
  ctx: Ctx,
  root: string,
  ids: string[],
  batchReview: BatchReviewGate | undefined,
): Promise<{ ok: true; touch: { map: TouchMap; neighbors: Record<string, string[]> }; items: BatchReviewItem[] } | { ok: false; error: string }> {
  const touch = await queueTouchMap(ctx, root, ids)
  if (!touch.ok) return { ok: false, error: touch.error }
  if (!batchReview) return { ok: true, touch, items: [] }
  const collected = await queueItemChanges(ctx, root, ids)
  if (!collected.ok) return { ok: false, error: collected.error }
  const assembled = queueBatchItems(root, ids, collected.changes)
  if (!assembled.ok) return { ok: false, error: assembled.error }
  return { ok: true, touch, items: assembled.items }
}
