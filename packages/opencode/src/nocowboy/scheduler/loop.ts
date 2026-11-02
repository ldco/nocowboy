import { Cause, Duration, Effect } from "effect"
import * as Log from "@nocowboy/core/util/log"
import type { BackgroundJob } from "@/background/job"
import { backgroundJobExecutor } from "./job-executor"
import { tickEffect } from "./index"
import { errorText } from "./store"

const log = Log.create({ service: "scheduler" })
const DEFAULT_INTERVAL_MS = 5_000

let started = false

/**
 * Start the process-wide scheduler exactly once. Every NoCowboy process may run
 * it: the cross-process claim in `tick` makes concurrent loops safe, so two
 * processes on one data dir still fire a due task once.
 *
 * The loop is forked detached from the instance bootstrap because a schedule is
 * global to the data dir, not to one project.
 */
export function startOnce(job?: BackgroundJob.Interface): Effect.Effect<void> {
  return Effect.suspend(() => {
    if (process.env.NOCOWBOY_SCHEDULE_DISABLED === "1") return Effect.void
    // Test processes must never claim tasks from the developer's real data dir.
    if (process.env.NODE_ENV === "test") return Effect.void
    if (started) return Effect.void
    started = true
    return loop(job).pipe(Effect.forkDetach, Effect.asVoid)
  })
}

function loop(job?: BackgroundJob.Interface): Effect.Effect<never> {
  const interval = Math.max(
    50,
    Number(process.env.NOCOWBOY_SCHEDULE_INTERVAL_MS ?? DEFAULT_INTERVAL_MS) || DEFAULT_INTERVAL_MS,
  )
  const executor = job ? backgroundJobExecutor(job) : undefined
  return Effect.gen(function* () {
    while (true) {
      yield* tickEffect({ executor }).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => log.warn("scheduler tick failed", { err: errorText(Cause.squash(cause)) })),
        ),
      )
      yield* Effect.sleep(Duration.millis(interval))
    }
  }) as Effect.Effect<never>
}

/** Test hook. */
export function reset(): void {
  started = false
}
