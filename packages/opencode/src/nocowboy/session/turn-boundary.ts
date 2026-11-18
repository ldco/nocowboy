/**
 * Turn boundary — the stage that runs before the model sees a step.
 *
 * It used to live inline in `session/prompt.ts`: stale-build stop, roadmap
 * reconcile, approval enqueue, merge-queue drain and the per-item pipeline ran
 * one after another, blocking the first LLM call. A slow verifier inside the
 * drain therefore looked like a hung session: on 2026-11-14 `pnpm run test:unit`
 * ran 327 s and the user saw a blank chat.
 *
 * The stage returns text for the caller and never holds the step past its
 * deadline. The stages live in `turn-boundary-stages.ts`.
 */
import { BuildIdentity } from "@/nocowboy/build-identity"
import { Autopilot } from "@/nocowboy/session/autopilot"
import { GoalService, type Goal } from "@/nocowboy/session/goal"
import * as TaskWorktree from "@/nocowboy/roadmap/task-worktree"
import { drainStage, pipelineStage } from "./turn-boundary-merge"
import {
  DEFAULT_TURN_BOUNDARY_DEADLINE_MS,
  reconcileStage,
  type BoundaryConfig,
  type TurnBoundaryNote,
  type TurnBoundaryResult,
  type TurnBoundarySeams,
} from "./turn-boundary-stages"

export * from "./turn-boundary-stages"
export * from "./turn-boundary-merge"

export interface TurnBoundaryInput {
  root: string
  /** The user's directory, used to detect a task worktree (which owns its own state). */
  directory: string
  sessionID: string
  config: BoundaryConfig
  goal: Goal | undefined
  deadlineMs?: number
  seams?: TurnBoundarySeams
  /**
   * Called with the single verifier progress line while the drain runs. The
   * caller owns the part: it replaces the text instead of adding rows.
   */
  onProgress?: (line: string) => void
}

/**
 * Run the pre-step stage. Order is fixed and matches the old inline blocks:
 * stale stop → reconcile → approval enqueue + drain → item pipeline. Only the
 * stale stop is allowed to end the step; everything else appends text.
 */
export async function runTurnBoundary(input: TurnBoundaryInput): Promise<TurnBoundaryResult> {
  const { root, directory, sessionID, config, goal } = input
  const deadline = input.deadlineMs ?? DEFAULT_TURN_BOUNDARY_DEADLINE_MS
  const seams = input.seams ?? {}
  const text: string[] = []
  const notes: TurnBoundaryNote[] = []

  const halt = Autopilot.staleBuildStop({
    stale: seams.stale ? seams.stale() : BuildIdentity.staleReason(),
    auto: goal?.auto === true,
  })
  if (halt.stop) return { text: [halt.text ?? "Stale harness build: run paused."], notes, stop: "stale", background: false }
  if (!goal?.auto || !goal.roadmap) return { text, notes, background: false }
  if (TaskWorktree.isTaskWorktreeRoot(root, directory)) return { text, notes, background: false }

  const reconciled = await reconcileStage({ root, sessionID, deadline, seams })
  notes.push(...reconciled.notes)
  const drained = await drainStage({ root, sessionID, config, deadline, seams, ...(input.onProgress ? { onProgress: input.onProgress } : {}) })
  text.push(...drained.text)
  notes.push(...drained.notes)
  for (const _merged of drained.merged) GoalService.markMerged(sessionID)
  const pipeline = await pipelineStage({ root, goal, config, deadline, seams })
  text.push(...pipeline.text)
  notes.push(...pipeline.notes)

  return { text, notes, background: reconciled.background || drained.background || pipeline.background }
}
