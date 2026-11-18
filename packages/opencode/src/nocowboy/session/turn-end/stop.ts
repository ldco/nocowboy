import { Effect } from "effect"
import { NoCowboySession } from "@/nocowboy/session"
import { TuiEvent } from "@/cli/cmd/tui/event"
import { GoalService } from "@/nocowboy/session/goal"
import type { TurnEndDeps } from "./types"

export interface StopToast {
  title?: string
  message: string
  variant: "warning" | "info"
  duration?: number
}

/**
 * End the run: the goal is cleared, the lease is released and the UI sees a
 * null goal, so nothing keeps a stopped run looking alive. A toast explains the
 * stop when the reason is not obvious from the transcript.
 */
export function stopRun(deps: TurnEndDeps, toast?: StopToast): Effect.Effect<void> {
  return Effect.gen(function* () {
    if (toast) {
      yield* deps.bus
        .publish(TuiEvent.ToastShow, {
          ...(toast.title ? { title: toast.title } : {}),
          message: toast.message,
          variant: toast.variant,
          duration: toast.duration ?? 8000,
        })
        .pipe(Effect.ignore)
    }
    GoalService.clear(deps.sessionID)
    yield* deps.releaseRunLease
    yield* deps.bus.publish(NoCowboySession.Event.Goal, { sessionID: deps.sessionID, goal: null })
  })
}
