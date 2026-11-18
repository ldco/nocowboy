import { Effect } from "effect"
import { Autopilot } from "@/nocowboy/session/autopilot"
import { roadmapParallel } from "@/nocowboy/session/goal"
import type { Goal } from "@/nocowboy/session/goal"
import * as TaskWorktree from "@/nocowboy/roadmap/task-worktree"
import { roadmapMetadataFromConfig } from "@/nocowboy/roadmap/metadata"
import { exhaustedTasks, type ExhaustedTask } from "@/nocowboy/roadmap/worker-session"
import { roadmapRoot } from "./preflight"
import type { TurnEndDeps } from "./types"

export interface Batch {
  summary: Autopilot.RoadmapSummary
  inProgress: string[]
  batch: string[]
  claimed: string[]
  width: number
  isolation: string
  stuckReviews: ExhaustedTask[]
}

/**
 * Compute the batch the continuation will name, provision its worktrees and
 * render the isolation instruction.
 *
 * The batch is the items that may START now: actionable, dependency-satisfied,
 * roadmap order, capped by the stored width; in-flight items keep it. Width is
 * the real batch size, so a sequential roadmap gets sequential instructions
 * instead of a batch prompt. A worktree left by an interrupted process IS work
 * in flight even when its row never reached in_progress; it leads the batch, or
 * a restart orphans the half-done item and starts the next one.
 */
export function prepareBatch(
  deps: TurnEndDeps,
  goal: Goal,
  input: { summary: Autopilot.RoadmapSummary; inProgress: string[]; auditDue: boolean },
): Effect.Effect<Batch> {
  return Effect.gen(function* () {
    const root = roadmapRoot(deps)
    const isolated = goal.roadmap === true && goal.isolate !== false
    // Parallelism requires isolation — --no-isolate runs sequential whatever the
    // goal stores, because workers without worktrees would overwrite each other
    // in the human's tree.
    const parallel = isolated ? roadmapParallel(goal.parallel) : 1
    let summary = input.summary
    let inProgress = input.inProgress
    let resumableIDs: string[] = []
    let worktreesKnown = false
    if (isolated && !TaskWorktree.isTaskWorktreeRoot(root, deps.directory)) {
      // Reconcile merged-but-unrecorded stages before resuming: a crashed finish
      // must not leave the plan describing stale state. It can also UNDO a false
      // merge, so the summary must be re-read before the batch is computed.
      yield* Effect.promise(() => TaskWorktree.reconcile({ root, repair: true }))
      const listed = yield* Effect.promise(() => TaskWorktree.status({ root }))
      resumableIDs = listed.ok ? listed.items.map((item) => item.id) : []
      worktreesKnown = listed.ok
      summary = yield* Effect.promise(() => Autopilot.readRoadmap(root))
      inProgress = summary.inProgress
    }
    // A review whose agent spent its retry budget cannot progress on its own.
    // The harness names it first and claims no new item beside it: a stuck
    // review is a blocker, not a free slot.
    const stuckReviews = exhaustedTasks(root, [...inProgress, ...summary.inReview])
    // nocowboy_change — durable slot pool: a claim is persisted, survives a
    // restart and is never duplicated; a merged/blocked item releases its slot
    // and the next ready item is claimed at once.
    const pool = Autopilot.poolBatch({
      root,
      summary,
      width: parallel,
      inProgress,
      existingWorktrees: resumableIDs,
      ...(worktreesKnown ? { worktreeEvidence: true } : {}),
      stuckReviews,
      fill: !input.auditDue,
    })
    // An item in flight keeps its row `planned` until it merges, so the
    // roadmap's `in_progress` list cannot be the in-flight set. The pool's
    // active claims are; the continuation names them and never claims a batch
    // the harness did not grant.
    const batch = pool.active
    const width = Math.max(1, batch.length)
    const isolation = yield* isolationInstruction(deps, goal, {
      isolated,
      width,
      batch,
      inProgress,
      auditDue: input.auditDue,
    })
    return { summary, inProgress, batch, claimed: pool.claimed, width, isolation, stuckReviews } as const
  })
}

/** Re-attach (never invent) the worktrees the batch runs in, then render the rules. */
function isolationInstruction(
  deps: TurnEndDeps,
  goal: Goal,
  input: {
    isolated: boolean
    width: number
    batch: string[]
    inProgress: string[]
    auditDue: boolean
  },
) {
  return Effect.gen(function* () {
    if (!input.isolated || (input.auditDue && input.inProgress.length === 0)) return ""
    const root = roadmapRoot(deps)
    const worktrees: TaskWorktree.TaskWorktreeInfo[] = []
    let worktreeError: string | undefined
    let dirty: string[] = []
    let insideWorktree = false
    if (!input.auditDue || input.inProgress.length > 0) {
      const alreadyInside = TaskWorktree.isTaskWorktreeRoot(root, deps.directory)
      insideWorktree = alreadyInside
      if (!alreadyInside) {
        // The harness provisions the worktrees — the conductor should never
        // have to remember a git command. Idempotent: an existing
        // branch/worktree from an interrupted run is re-attached. Entering with
        // auditDue is only possible for in-flight items, so no new work starts
        // while the audit is pending.
        const metrics = deps.metricsFor(goal)
        for (const item of input.batch) {
          const prepared = yield* Effect.promise(() =>
            TaskWorktree.ensure({ root, id: item, ...(metrics ? { metrics } : {}) }),
          )
          if (prepared.ok) worktrees.push(prepared.info)
          else worktreeError ??= prepared.error
        }
        const trunkRoadmap = roadmapMetadataFromConfig(yield* deps.config.get())
        const changes = yield* Effect.promise(() =>
          TaskWorktree.trunkChanges(root, trunkRoadmap ? { roadmap: trunkRoadmap } : {}),
        )
        if (changes.ok) dirty = changes.blocked
      }
    }
    return Autopilot.isolationInstruction({
      enabled: input.isolated,
      parallel: input.width,
      inProgress: input.inProgress,
      worktrees,
      ...(worktreeError ? { error: worktreeError } : {}),
      ...(dirty.length > 0 ? { dirty } : {}),
      ...(insideWorktree ? { inside: true } : {}),
      ...(input.auditDue ? { auditDue: true } : {}),
    })
  })
}
