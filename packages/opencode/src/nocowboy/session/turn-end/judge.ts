import { Effect } from "effect"
import { MessageV2 } from "@/session/message-v2"
import { NoCowboySession } from "@/nocowboy/session"
import { NoCowboySessionPromptQueue } from "@/nocowboy/session/prompt-queue"
import { GoalService, type Goal } from "@/nocowboy/session/goal"
import { Autopilot } from "@/nocowboy/session/autopilot"
import { evidenceText, type ProgressSnapshot } from "@/nocowboy/session/goal-liveness"
import { stopRun } from "./stop"
import type { TurnEndDeps } from "./types"

export interface JudgeVerdict {
  /** The judge is not needed, or its model resolved: continuation is allowed. */
  judgeReady: boolean
  stopped: boolean
}

/**
 * The LLM judge of a goal, and the two stops it owns: a met/impossible goal and
 * an exhausted turn budget. A roadmap goal whose completion is deterministic
 * still needs no judge, so the continuation never depends on the judge model.
 *
 * On a non-stop verdict the ReAct counter is bumped and the goal is published
 * with the roadmap step, progress and remaining-work checklist, so the TUI can
 * show which item the run is on and the sidebar can list what is left.
 */
export function judgeGoal(
  deps: TurnEndDeps,
  goal: Goal,
  summary: Autopilot.RoadmapSummary,
  progress: ProgressSnapshot | undefined,
): Effect.Effect<JudgeVerdict> {
  return Effect.gen(function* () {
    const useJudge = Autopilot.judgeRequired(goal.roadmap === true, summary)
    // The judge transcript is only needed when the judge runs. Building it is
    // O(history) and used to run every turn even for a roadmap goal.
    const judgeModelMsgs = useJudge
      ? yield* MessageV2.toModelMessagesEffect(
          NoCowboySessionPromptQueue.scope(
            deps.sessionID,
            yield* MessageV2.filterCompactedEffect(deps.sessionID),
          ),
          deps.model,
        )
      : []
    // Resolve the real language model for the judge. Passing the Provider.Model
    // metadata (the old `model as any`) made generateObject throw, so a goal
    // could never be judged "met".
    const judgeModel = useJudge
      ? yield* deps.provider.getLanguage(deps.model).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
      : undefined
    if (useJudge && !judgeModel) {
      // Structural failure (provider/model cannot be resolved), not a "not met"
      // verdict. Auto-injecting here would spend tokens on a goal that can never
      // be judged satisfied, so continuation is suppressed for this turn.
      yield* Effect.logWarning("goal judge model unavailable; autopilot continuation suppressed", {
        sessionID: deps.sessionID,
      })
    }
    const goalMet =
      useJudge && judgeModel
        ? yield* Effect.promise(() =>
            GoalService.evaluate({
              condition: goal.condition,
              messages: judgeModelMsgs,
              model: judgeModel,
              evidence: evidenceText(progress),
            }),
          )
        : null
    if (goalMet?.ok || goalMet?.impossible) {
      yield* Effect.logInfo(goalMet?.ok ? "goal met, stopping" : "goal impossible, stopping")
      yield* stopRun(deps)
      return { judgeReady: judgeModel !== undefined, stopped: true } as const
    }
    if (GoalService.exhausted(deps.sessionID)) {
      yield* Effect.logInfo("goal turn budget exhausted, stopping")
      yield* stopRun(deps)
      return { judgeReady: judgeModel !== undefined, stopped: true } as const
    }
    GoalService.bumpReact(deps.sessionID)
    // No `?? goal` fallback here: a concurrent /goal clear must publish null
    // (the goal is gone), not resurrect the stale in-memory object.
    const bumped = GoalService.get(deps.sessionID)
    const roadmapInfo =
      goal.roadmap && summary.hasFeatures
        ? {
            stage: Autopilot.currentStage(summary),
            done: summary.done,
            total: summary.total,
            items: Autopilot.actionItems(summary),
          }
        : undefined
    yield* deps.bus.publish(NoCowboySession.Event.Goal, {
      sessionID: deps.sessionID,
      goal: bumped ? (roadmapInfo ? { ...bumped, ...roadmapInfo } : bumped) : null,
    })
    return { judgeReady: !useJudge || judgeModel !== undefined, stopped: false } as const
  })
}
