import { renderBatchReviewVerdict, type BatchReviewItem, type BatchReviewVerdict } from "@/nocowboy/audit/batch-review"
import type { BatchReviewGate } from "@/nocowboy/audit/batch-review/production"
import { runMergeQueue, stackCommandsFor, type PrefixVerdict, type QueueStepOutcome, type StackVerifyResolution } from "../merge-queue"
import { reanchorReview } from "../merge-artifact"
import { emitStep, type Ctx } from "../task-worktree-git"
import type { FinishInput, FinishResult } from "../task-worktree-finish-types"
import type { WorktreeRunOptions } from "../worktree-runner"
import { batchEvidenceFrom } from "./queue-solo"
import type { VerifyRun } from "./run-verify"
import { prepareStack } from "./queue-stack"
import type { QueueFailureReport } from "./queue-types"

/** One window's outcome, exactly as the merge queue reported it. */
export interface QueueRun {
  merged: string[]
  failed: QueueFailureReport[]
  runs: number
  bisectionRuns: number
  error?: string
  conflicts: string[]
  cancelled: boolean
  timedOut: boolean
}

/** What the windows of one queue share: tips, prepared trees, the verdict. */
interface RunnerState {
  originalTips: Map<string, string>
  directories: Map<string, string>
  stackedTrees: Map<string, string>
  verdict?: BatchReviewVerdict
}

export interface QueueRunnerDeps {
  ctx: Ctx
  root: string
  message?: string | undefined
  options: WorktreeRunOptions
  /** The stack verifier resolved from the items themselves. */
  resolution: StackVerifyResolution
  batchReview?: BatchReviewGate | undefined
  /** One-hop import neighbours of the batch, for batch-review. */
  neighbors: Record<string, string[]>
  batchItems: BatchReviewItem[]
  finish: (input: FinishInput) => Promise<FinishResult>
  /** Run the project verifier in a prepared worktree. */
  verify: (ctx: Ctx, directory: string, commands: { cmd: string }[]) => Promise<VerifyRun>
}

/** Rebase the remaining branches onto the current stack. */
async function prepareWindow(deps: QueueRunnerDeps, state: RunnerState, remaining: string[]): Promise<QueueStepOutcome> {
  const prepared = await prepareStack(deps.ctx, deps.root, remaining, state.originalTips, deps.message)
  state.directories = prepared.directories
  state.stackedTrees = prepared.trees
  if (prepared.ok) return { ok: true }
  return {
    ok: false,
    error: prepared.error,
    conflicts: prepared.conflicts,
    cancelled: prepared.cancelled,
    timedOut: prepared.timedOut,
  }
}

/**
 * One run per prefix: the project verifier and every item in the prefix, in
 * queue order. A cross-item break shows up here and prefix bisection attributes
 * it to the first branch that cannot stack.
 */
async function verifyPrefix(deps: QueueRunnerDeps, state: RunnerState, prefix: string[]): Promise<PrefixVerdict> {
  const id = prefix[prefix.length - 1]
  const directory = id ? state.directories.get(id) : undefined
  if (!id || !directory) return { ok: false, output: `no prepared worktree for "${id}"` }
  const result = await deps.verify(deps.ctx, directory, stackCommandsFor(deps.resolution, prefix).map((cmd) => ({ cmd })))
  if (!result.ok) {
    // A silent command (grep, test) still has to name itself as evidence: an
    // empty output falls back to the error, which names the directive.
    return {
      ok: false,
      output: result.output && result.output.trim() ? result.output : (result.error ?? "verification failed"),
      cancelled: result.cancelled,
      timedOut: result.timedOut,
    }
  }
  // The stack is green, so the tree that will merge is now proven. Only HERE is
  // the APPROVED verdict re-anchored to it — never before the verifier accepted
  // the prefix. A branch isolated as failing keeps its pre-stack verdict.
  for (const member of prefix) {
    const tree = state.stackedTrees.get(member)
    if (!tree) return { ok: false, output: `no stacked tree for "${member}"` }
    const reanchored = reanchorReview(deps.root, member, tree)
    if (!reanchored.ok) {
      return { ok: false, output: `cannot re-anchor the review of "${member}" onto the verified stack tree: ${reanchored.error}` }
    }
  }
  return { ok: true }
}

/** Merge one branch through `finish`, with the batch verdict as its evidence. */
async function mergeOne(deps: QueueRunnerDeps, state: RunnerState, id: string): Promise<QueueStepOutcome> {
  const result = await deps.finish({
    root: deps.root,
    id,
    message: deps.message,
    ...(state.verdict ? { batch: batchEvidenceFrom(state.verdict) } : {}),
    ...deps.options,
  })
  if (result.ok) return { ok: true }
  return { ok: false, error: result.error, conflicts: result.conflicts, cancelled: result.cancelled, timedOut: result.timedOut }
}

/**
 * The queue runs one window at a time, but batch-review is about the WHOLE
 * batch: an item in another window can still rename a contract this window
 * uses. So the first verified window reviews every item's diff once, and later
 * windows reuse that verdict instead of paying twice.
 */
async function reviewBatch(deps: QueueRunnerDeps, state: RunnerState): Promise<QueueStepOutcome> {
  if (!deps.batchReview) return { ok: true }
  if (state.verdict) {
    return state.verdict.consequence.allowMerge
      ? { ok: true }
      : { ok: false, error: renderBatchReviewVerdict(state.verdict) }
  }
  let verdict: BatchReviewVerdict
  try {
    verdict = await deps.batchReview({ items: deps.batchItems, neighbors: deps.neighbors })
  } catch (error) {
    return { ok: false, error: `batch-review failed before the merge: ${error instanceof Error ? error.message : String(error)}` }
  }
  state.verdict = verdict
  emitStep(deps.ctx, "batch-review", `→ batch-review ${verdict.status.toUpperCase()} for ${deps.batchItems.length} item(s): ${verdict.reason}`)
  if (!verdict.consequence.allowMerge) return { ok: false, error: renderBatchReviewVerdict(verdict) }
  return { ok: true }
}

/** Run one window: prepare the stack, verify the prefixes, merge, review. */
export function createQueueRunner(deps: QueueRunnerDeps) {
  const state: RunnerState = { originalTips: new Map(), directories: new Map(), stackedTrees: new Map() }
  const run = async (window: string[]): Promise<QueueRun> => {
    const outcome = await runMergeQueue({
      ids: window,
      prepare: (remaining) => prepareWindow(deps, state, remaining),
      verify: (prefix) => verifyPrefix(deps, state, prefix),
      merge: (id) => mergeOne(deps, state, id),
      ...(deps.batchReview ? { review: () => reviewBatch(deps, state) } : {}),
    })
    return {
      merged: outcome.merged,
      failed: outcome.failed.map((item) => ({ id: item.id, output: item.output, report: item.report })),
      runs: outcome.runs,
      bisectionRuns: outcome.bisectionRuns,
      ...(outcome.error ? { error: outcome.error } : {}),
      conflicts: outcome.conflicts,
      cancelled: outcome.cancelled,
      timedOut: outcome.timedOut,
    }
  }
  return { run, verdict: () => state.verdict }
}
