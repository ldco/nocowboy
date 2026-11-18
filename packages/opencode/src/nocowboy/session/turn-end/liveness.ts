import { Effect, Option } from "effect"
import { Autopilot } from "@/nocowboy/session/autopilot"
import type { Goal } from "@/nocowboy/session/goal"
import { collectProgress, repeatedFinals, sameProgress, wallClockExhausted } from "@/nocowboy/session/goal-liveness"
import { assistantText } from "@/session/handoff-chain-source"
import { stopRun } from "./stop"
import type { TurnEndDeps, TurnEndState } from "./types"

export interface Liveness {
  stopped: boolean
  stall: { action: "continue" | "escalate" | "stop"; count: number }
  /** The in-flight set as the roadmap reports it (a stage may still be open). */
  inProgress: string[]
}

/**
 * Deterministic stage gate (+ stall guard, + judged-goal liveness).
 *
 * The stall key tracks actionable roadmap items only for a roadmap goal; a
 * custom judged goal keeps the old in-progress key so its own budget, not the
 * roadmap, decides when it stops. For a judged goal the repository is the only
 * proof that a turn did work: a continuation repeating the same fingerprint is
 * the 2026-11-10 loop (a goal re-sending a task a routed turn had completed).
 * Roadmap runs are excluded — the roadmap itself bounds and changes them.
 */
export function liveness(
  deps: TurnEndDeps,
  goal: Goal,
  summary: Autopilot.RoadmapSummary,
  state: TurnEndState,
): Effect.Effect<Liveness> {
  return Effect.gen(function* () {
    const inProgress = summary.inProgress
    const stallKey =
      goal.roadmap && summary.hasFeatures
        ? [...summary.actionable].sort().join(",")
        : [...inProgress].sort().join(",")
    const stall = Autopilot.stallAction({ key: stallKey, previous: state.autoStages.get(deps.sessionID) })
    state.autoStages.set(deps.sessionID, { key: stallKey, count: stall.count })
    if (!goal.auto || goal.roadmap === true) return { stopped: false, stall, inProgress } as const

    const measured = collectProgress(deps.leaseRoot)
    const stopGoal = (reason: string, message: string) =>
      Effect.gen(function* () {
        yield* Effect.logInfo("autopilot liveness stop", { sessionID: deps.sessionID, reason, head: measured?.head })
        yield* stopRun(deps, { message, variant: "warning" })
        return true
      })
    if (measured) {
      const progressState = sameProgress(
        state.progress ? { fingerprint: state.progress.fingerprint, count: state.progressCount } : undefined,
        measured.fingerprint,
      )
      state.progress = measured
      state.progressCount = progressState.count
      if (progressState.stalled) {
        const stopped = yield* stopGoal(
          "stalled: no repo change",
          `Autopilot stopped: no repository change across ${progressState.count} turns (HEAD ${measured.head}). The goal is cleared — report the blocker or re-arm it explicitly.`,
        )
        return { stopped, stall, inProgress } as const
      }
    }
    // The final text lives on the persisted message, not on the processor
    // handle (which carries the info only).
    const persisted = yield* deps.sessions
      .findMessage(deps.sessionID, (m) => m.info.id === deps.message.id)
      .pipe(Effect.catchCause(() => Effect.succeed(Option.none())))
    if (Option.isSome(persisted)) state.recentFinals.push(assistantText(persisted.value))
    if (state.recentFinals.length > 3) state.recentFinals.shift()
    if (repeatedFinals(state.recentFinals)) {
      const stopped = yield* stopGoal(
        "stalled: repeated report",
        "Autopilot stopped: the last turns reported the same state. The goal is cleared.",
      )
      return { stopped, stall, inProgress } as const
    }
    if (
      wallClockExhausted({
        createdAt: goal.createdAt,
        now: Date.now(),
        auto: goal.auto,
        // The surrounding branch already excluded roadmap goals.
        roadmap: false,
      })
    ) {
      const stopped = yield* stopGoal(
        "wall clock exhausted",
        "Autopilot stopped: the goal exceeded its wall-clock budget. The goal is cleared; re-arm it if the work is still needed.",
      )
      return { stopped, stall, inProgress } as const
    }
    return { stopped: false, stall, inProgress } as const
  })
}
