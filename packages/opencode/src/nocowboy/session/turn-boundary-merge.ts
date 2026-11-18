/**
 * Merge and pipeline stages of the turn boundary: the durable queue drain and
 * the per-item review pipeline. Each returns text/notes and respects the
 * deadline; work that outlives it keeps running and the step says so.
 */
import type { Goal } from "@/nocowboy/session/goal"
import { roadmapParallel } from "@/nocowboy/session/goal"
import { Autopilot } from "@/nocowboy/session/autopilot"
import { clearApproval, hasApproval } from "@/nocowboy/roadmap/worker-session"
import * as TaskWorktree from "@/nocowboy/roadmap/task-worktree"
import * as AutoMerge from "@/nocowboy/roadmap/auto-merge"
import { roadmapMetadataFromConfig, roadmapPipelineFromConfig } from "@/nocowboy/roadmap/metadata"
import { createProjectBatchReviewGate } from "@/nocowboy/audit/batch-review/wiring"
import { semanticSettingsFromConfig } from "@/nocowboy/audit/semantic/live"
import * as ItemPipeline from "@/nocowboy/roadmap/item-pipeline"
import type { WorktreeProgress } from "@/nocowboy/roadmap/worktree-runner"
import { verifyProgressLine } from "@/nocowboy/roadmap/verify-progress"
import { withinDeadline, type BoundaryConfig, type TurnBoundaryNote, type TurnBoundarySeams } from "./turn-boundary-stages"


/** An explicit `approve` enters the same queue as a verdict, so the batch is verified as ONE stack. */
function enqueueApprovals(root: string, inReview: string[]): TurnBoundaryNote[] {
  const notes: TurnBoundaryNote[] = []
  for (const id of inReview) {
    if (!hasApproval(root, id)) continue
    clearApproval(root, id)
    const queued = AutoMerge.enqueuePending(root, id)
    if (!queued.ok) notes.push({ level: "warn", message: "auto-merge enqueue failed", data: { id, error: queued.error } })
  }
  return notes
}

/**
 * ADR-027: a verdict only enqueues; this stage drains. Explicit `approve` enters
 * the same queue, so the approved batch is verified as ONE rebase stack in
 * roadmap order. A drain that outlives the deadline keeps going.
 */
export async function drainStage(input: {
  root: string
  sessionID: string
  config: BoundaryConfig
  deadline: number
  seams: TurnBoundarySeams
  onProgress?: (line: string) => void
}): Promise<{ text: string[]; notes: TurnBoundaryNote[]; merged: string[]; background: boolean }> {
  const now = input.seams.now ?? Date.now
  const text: string[] = []
  const notes: TurnBoundaryNote[] = []
  const summary = input.seams.summary ? await input.seams.summary() : await Autopilot.readRoadmap(input.root)
  notes.push(...enqueueApprovals(input.root, summary.inReview))

  let background = false
  if ((input.seams.pending ? input.seams.pending() : AutoMerge.readPending(input.root)).length > 0) {
    const mergeRoadmap = roadmapMetadataFromConfig(input.config)
    const batchReview = await createProjectBatchReviewGate({
      root: input.root,
      settings: semanticSettingsFromConfig(input.config),
    })
    const drain = input.seams.drain ?? AutoMerge.drainPending
    const started = now()
    const report = input.onProgress
      ? (event: WorktreeProgress) => {
          const line = verifyProgressLine(event, now() - started)
          if (line) input.onProgress?.(line)
        }
      : undefined
    const drained = await withinDeadline(
      drain({
        root: input.root,
        waitMs: 1_000,
        sessionID: input.sessionID,
        batchReview,
        ...(mergeRoadmap ? { roadmap: mergeRoadmap } : {}),
        ...(report ? { onProgress: report } : {}),
      }),
      input.deadline,
    )
    if (!drained.settled) {
      background = true
      text.push(
        `Merge/verify is still running (${Math.round((now() - started) / 1000)} s so far). ` +
          `The step continues; the queue is durable and the next boundary reports the result.`,
      )
    } else if (!drained.ok) {
      notes.push({ level: "warn", message: "merge drain failed", data: { error: drained.error } })
    }
  }

  const digest = AutoMerge.digestEvents(input.root, AutoMerge.takeMergeEvents(input.root))
  if (digest.text) text.push(digest.text)
  return { text, notes, merged: digest.merged, background }
}

/**
 * ADR-026: per-item pipeline. Activation is explicit project config, not the
 * roadmap. Entering the reviewer stage is the harness's transition.
 */
export async function pipelineStage(input: {
  root: string
  goal: Goal
  config: BoundaryConfig
  deadline: number
  seams: TurnBoundarySeams
}): Promise<{ text: string[]; notes: TurnBoundaryNote[]; background: boolean }> {
  const text: string[] = []
  const notes: TurnBoundaryNote[] = []
  const drive: NonNullable<TurnBoundarySeams["drive"]> =
    input.seams.drive ??
    ((args) => ItemPipeline.drive(args) as Promise<Awaited<ReturnType<typeof ItemPipeline.drive>>>)
  const pipeline = await withinDeadline(
    drive({
      root: input.root,
      width: roadmapParallel(input.goal.parallel),
      enabled: roadmapPipelineFromConfig(input.config),
      beginReview: (id: string) => TaskWorktree.review({ root: input.root, id }),
    }),
    input.deadline,
  )
  if (!pipeline.settled) {
    text.push("Item pipeline step is still running in the background; the next boundary reports it.")
    return { text, notes, background: true }
  }
  if (!pipeline.ok) {
    notes.push({ level: "warn", message: "item pipeline step failed", data: { error: pipeline.error } })
    return { text, notes, background: false }
  }
  if (pipeline.value.error) notes.push({ level: "warn", message: "item pipeline step failed", data: { error: pipeline.value.error } })
  if (pipeline.value.blocked.length > 0)
    notes.push({
      level: "warn",
      message: "item pipeline blocked items after the review budget",
      data: { blocked: pipeline.value.blocked },
    })
  if (pipeline.value.text) text.push(pipeline.value.text)
  return { text, notes, background: false }
}
