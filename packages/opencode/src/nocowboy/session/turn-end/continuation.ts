import { Effect } from "effect"
import { NoCowboySessionPromptQueue } from "@/nocowboy/session/prompt-queue"
import { GoalService, type Goal } from "@/nocowboy/session/goal"
import { Autopilot, AUTO_CONTINUE_MAX } from "@/nocowboy/session/autopilot"
import { evidenceText } from "@/nocowboy/session/goal-liveness"
import { readStageNotes } from "@/nocowboy/session/preflight-stages"
import { hasBlockingEscalation } from "@/nocowboy/session/open-escalations"
import { roadmapRoot } from "./preflight"
import type { Batch } from "./batch"
import type { TurnEndDeps, TurnEndState, TurnEndTrigger } from "./types"

export interface ContinueInput {
  goal: Goal
  batch: Batch
  audit: string
  auditDue: boolean
  /** False when the judge was needed and its model could not be resolved. */
  judgeReady: boolean
  /** Read once per boundary: an open blocking P0 waits for a human decision. */
  escalations: Awaited<ReturnType<typeof import("@/nocowboy/session/open-escalations").readOpenEscalations>>
}

export interface ContinueGate {
  trigger: TurnEndTrigger
  stall: { action: "continue" | "escalate" | "stop" }
  escalations: ContinueInput["escalations"]
  judgeReady: boolean
  max: number
  hasFeatures: boolean
  auto: boolean
  roadmap: boolean
}

/**
 * Autopilot: the model stopped on its own but the goal is not met, so a
 * synthetic continuation keeps the run going with no human "continue".
 *
 * `hasFollowup` guards against piling up when the user already queued something
 * newer, and a live handoff chain is its own driver for this turn — injecting
 * here would re-send the goal condition the chain is already executing (the
 * 2026-11-10 loop).
 */
export function shouldContinue(deps: TurnEndDeps, state: TurnEndState, gate: ContinueGate): boolean {
  const { trigger } = gate
  // A stop hook already injected this turn's continuation; a second one would
  // start two turns. A stalled stage stops the injection instead of burning
  // tokens forever, and a judge that could not resolve its model suppresses
  // the continuation (a goal that can never be judged satisfied must not spend).
  if (trigger.stopHookContinued) return false
  if (gate.stall.action === "stop") return false
  if (!gate.judgeReady) return false
  return Autopilot.shouldContinue({
    auto: gate.auto,
    stopped: trigger.finished,
    blocked: trigger.result === "stop",
    blockingEscalation: hasBlockingEscalation(gate.escalations),
    continues: state.autoContinues,
    // The goal's turn budget is the real autopilot budget; the default
    // AUTO_CONTINUE_MAX only applies when a goal gives none. An unbounded
    // roadmap goal (maxTurns 0) has no cap, but a roadmap goal without a
    // readable roadmap falls back to the per-turn cap so it cannot spin.
    max: gate.roadmap && !gate.hasFeatures ? AUTO_CONTINUE_MAX : gate.max,
    // A prompt queued behind the turn — including behind a handoff chain — is
    // pending USER input: the autopilot must not inject.
    followupPending: NoCowboySessionPromptQueue.hasFollowup(deps.sessionID),
    handoffActive: NoCowboySessionPromptQueue.handoffActive(deps.sessionID),
  })
}

/**
 * Build and persist the continuation for the CURRENT goal. A goal cleared
 * during the turn (goal_clear, the session being deleted, a transfer) must stop
 * the loop: the start-of-turn snapshot is stale by definition, and falling back
 * to it re-injected work nobody owned (the 2026-11-05 ghost run).
 */
/** Build and persist the continuation for the batch the pool granted. */
export function injectContinuation(
  deps: TurnEndDeps,
  state: TurnEndState,
  input: ContinueInput,
  escalate: boolean,
) {
  return Effect.gen(function* () {
    const contGoal = GoalService.get(deps.sessionID)
    if (!contGoal) {
      yield* Effect.logInfo("autopilot stopped: goal was cleared during the turn", { sessionID: deps.sessionID })
      return
    }
    const { batch, goal } = input
    const root = roadmapRoot(deps)
    const continuation = Autopilot.buildContinuation({
      sessionID: deps.sessionID,
      goal: contGoal,
      evidence: evidenceText(state.progress),
      // The pool, not the roadmap status column, is the in-flight set.
      inProgress: batch.batch,
      claimed: batch.claimed,
      escalate,
      parallel: batch.width,
      isolation: batch.isolation,
      audit: input.audit,
      remediation: Autopilot.remediationInstruction(batch.summary.remediations ?? []),
      blocked: Autopilot.blockedInstruction(batch.summary),
      inReview: batch.summary.inReview,
      stages: readStageNotes(root, [...batch.inProgress, ...batch.summary.inReview]),
      stuckReviews: batch.stuckReviews,
      auditDue: input.auditDue,
      roadmap: goal.roadmap === true,
      // Only the first continuation carries the long scope+resume briefing:
      // every later turn already has the protocol in context and receives the
      // harness-resolved batch and worktrees instead.
      full: contGoal.react <= 1,
      previous: {
        agent: deps.agent.name,
        model: {
          providerID: deps.model.providerID,
          modelID: deps.model.id,
          variant: deps.overrideAgent?.variant ?? deps.lastUser.model.variant,
        },
        tools: deps.lastUser.tools,
      },
    })
    yield* deps.sessions.updateMessage(continuation.info)
    yield* deps.sessions.updatePart(continuation.part)
    // The queued synthetic message is hidden by scope() unless it is retargeted
    // as an owned follow-up, so the next turn sees it.
    NoCowboySessionPromptQueue.retarget(deps.sessionID, continuation.info.id)
    yield* Effect.logInfo("autopilot injected a continuation", { turn: contGoal.react })
  })
}
