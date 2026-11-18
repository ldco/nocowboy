import type { BatchReviewItem } from "@/nocowboy/audit/batch-review"
import { interactionSurface, writeTouchMapState, type InteractionSurface, type TouchMap } from "../touch-map"
import type { StackVerifyResolution } from "../merge-queue"
import { FOREIGN_SECTION_WAIT_MS, withTrunkLock } from "../trunk-lock"
import { normalizeID } from "../id"
import { emitStep, type Ctx } from "../task-worktree-git"
import { runVerify } from "./run-verify"
import type { FinishInput, FinishResult } from "../task-worktree-finish-types"
import { batchInputs, openQueueRoot, stackGate, validateQueuedItems, type QueueRoot } from "./queue-precheck"
import { createQueueRunner, type QueueRun } from "./queue-runner"
import { finishSolo } from "./queue-solo"
import { queueFailure, type FinishQueueInput, type FinishQueueResult, type QueueFailureReport } from "./queue-types"

type FinishFn = (input: FinishInput) => Promise<FinishResult>

interface QueueStop {
  error: string
  conflicts: string[]
  cancelled: boolean
  timedOut: boolean
}

/** Every id once, in queue order: a duplicate or an invalid id refuses the batch. */
export function normalizeQueueIds(rawIds: string[]): { ok: true; value: string[] } | { ok: false; error: string } {
  const ids: string[] = []
  for (const raw of rawIds ?? []) {
    const id = normalizeID(raw)
    if (!id) return { ok: false, error: `invalid task id: ${JSON.stringify(raw)}` }
    if (ids.includes(id)) return { ok: false, error: `the queue lists "${id}" twice` }
    ids.push(id)
  }
  return { ok: true, value: ids }
}

/**
 * Windows run one after another: the next window rebases on the trunk the
 * previous one produced, which is exactly what keeps shared-file items from
 * merging in one blind parallel step. Within a window the queue still bisects
 * an isolated failure, so a red item cannot block its disjoint peers.
 */
async function runWindows(run: (window: string[]) => Promise<QueueRun>, windows: string[][]) {
  const merged: string[] = []
  const failed: QueueFailureReport[] = []
  let runs = 0
  let bisectionRuns = 0
  let hardStop: QueueStop | undefined
  for (const window of windows) {
    const outcome = await run(window)
    merged.push(...outcome.merged)
    failed.push(...outcome.failed)
    runs += outcome.runs
    bisectionRuns += outcome.bisectionRuns
    if (outcome.error || outcome.conflicts.length > 0 || outcome.cancelled || outcome.timedOut) {
      hardStop = {
        error: outcome.error ?? "the merge queue stopped",
        conflicts: outcome.conflicts,
        cancelled: outcome.cancelled,
        timedOut: outcome.timedOut,
      }
      break
    }
  }
  return { merged, failed, runs, bisectionRuns, hardStop }
}

interface BatchPlan {
  queue: QueueRoot
  resolution: StackVerifyResolution
  touch: { map: TouchMap; neighbors: Record<string, string[]> }
  items: BatchReviewItem[]
  interaction: InteractionSurface
}

/** Locate, refuse early, and assemble the batch's deterministic inputs. */
async function prepareBatch(
  input: FinishQueueInput,
  ids: string[],
): Promise<{ ok: true; plan: BatchPlan } | { ok: false; result: FinishQueueResult }> {
  const { root: inputRoot, verify: commands, batchReview, ...options } = input
  const opened = await openQueueRoot(inputRoot, options)
  if (!opened.ok) return { ok: false, result: queueFailure(opened.error) }
  const queue = opened.queue
  const refused = (error: string, worktreeKept: boolean) =>
    ({ ok: false, result: queueFailure(error, { worktreeKept, logPath: queue.logPath }) }) as const
  const invalid = await validateQueuedItems(queue, ids)
  if (invalid) return refused(invalid.error, invalid.worktreeKept ?? false)
  const gate = stackGate(queue.root, ids, commands)
  if (!gate.ok) return refused(gate.error, true)
  const prepared = await batchInputs(queue.ctx, queue.root, ids, batchReview)
  if (!prepared.ok) return refused(prepared.error, true)
  return {
    ok: true,
    plan: {
      queue,
      resolution: gate.resolution,
      touch: prepared.touch,
      items: prepared.items,
      interaction: interactionSurface(prepared.touch.map),
    },
  }
}

/** The stack run: prepare, then merge window by window. */
async function runStack(input: FinishQueueInput, ids: string[], finish: FinishFn): Promise<FinishQueueResult> {
  const ready = await prepareBatch(input, ids)
  if (!ready.ok) return ready.result
  const { queue, resolution, touch, items, interaction } = ready.plan
  const { message, batchReview, ...options } = input
  // Persist for the next batch selection (the "previous touch map") and for
  // 1.27.0 batch-review. Best-effort: losing the state file degrades to no
  // previous zone, it never changes this queue's decision.
  writeTouchMapState(queue.root, touch.map)
  if (interaction.windows.length > 1) {
    emitStep(queue.ctx, "touch-map", `→ Очередь разведена по ${interaction.windows.length} окнам (пересечение файлов/соседей)`)
  }
  const runner = createQueueRunner({
    ctx: queue.ctx,
    root: queue.root,
    message,
    options,
    resolution,
    batchReview,
    neighbors: touch.neighbors,
    batchItems: items,
    finish,
    verify: (ctx: Ctx, directory: string, list: { cmd: string }[]) => runVerify(ctx, directory, list),
  })
  const settled = await runWindows(runner.run, interaction.windows)
  emitStep(queue.ctx, "queue", settled.hardStop || settled.failed.length > 0 ? `→ Очередь мержей остановлена` : `→ Очередь мержей: влито ${settled.merged.length}`)
  const verdict = runner.verdict()
  return {
    ok: !settled.hardStop && settled.failed.length === 0,
    merged: settled.merged,
    failed: settled.failed,
    conflicts: settled.hardStop?.conflicts ?? [],
    runs: settled.runs,
    bisectionRuns: settled.bisectionRuns,
    stackVerify: resolution.commands,
    single: false,
    interaction,
    ...(verdict ? { batchReview: verdict } : {}),
    ...(settled.hardStop ? { error: settled.hardStop.error } : {}),
    cancelled: settled.hardStop?.cancelled ?? false,
    timedOut: settled.hardStop?.timedOut ?? false,
    ...(settled.hardStop ? { worktreeKept: true } : {}),
    logPath: queue.logPath,
  }
}

/**
 * Finish a batch as a merge queue.
 *
 * One id is delegated to `finish` unchanged — the queue must not alter the
 * single-branch behaviour every existing caller depends on. Several ids are
 * verified as one rebase stack; a red stack is bisected to the minimal failing
 * branch, the green branches merge in queue order, and the failing one is
 * reported as `FAIL <id>` with the verifier's output.
 */
export async function runQueue(input: FinishQueueInput, finish: FinishFn): Promise<FinishQueueResult> {
  // The stack and the single-branch delegation share one trunk section: a
  // second runner must not merge into the middle of this stack.
  return withTrunkLock(input.root, () => runQueueUnlocked(input, finish), { timeoutMs: FOREIGN_SECTION_WAIT_MS })
}

async function runQueueUnlocked(input: FinishQueueInput, finish: FinishFn): Promise<FinishQueueResult> {
  const ids = normalizeQueueIds(input.ids ?? [])
  if (!ids.ok) return queueFailure(ids.error)
  if (ids.value.length === 0) return queueFailure("the merge queue is empty")
  const { root: inputRoot, message, verify: _verify, reanchor, batchReview, ...options } = input
  const [solo] = ids.value
  if (ids.value.length === 1 && !reanchor && solo) {
    return finishSolo({ inputRoot, id: solo, message, batchReview, options, finish })
  }
  return runStack(input, ids.value, finish)
}
