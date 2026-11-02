import { Effect } from "effect"
import type { BackgroundJob } from "@/background/job"
import { type Executor, type RunResult } from "./index"
import type { ScheduleTask } from "./store"

const CANCELLED_EXIT = 130

/**
 * Execute a claimed schedule through the existing BackgroundJob service.
 *
 * This is the job "base" the scheduler reuses: a scheduled run appears in
 * `BackgroundJob.list()` with the same `running/completed/error/cancelled`
 * lifecycle as a delegated task, and `BackgroundJob.wait` is the completion
 * signal. The durable task record remains the source of truth for the exit
 * code and for exactly-once claiming.
 */
export function backgroundJobExecutor(job: BackgroundJob.Interface): Executor {
  return (task, run, ctx) =>
    Effect.gen(function* () {
      const controller = new AbortController()
      const jobID = `schedule:${task.id}`
      let result: RunResult | undefined
      // The claim-level signal is aborted by `schedule cancel`; propagate it to
      // the local controller so the runner process is actually stopped.
      const forward = () => controller.abort()
      ctx.signal.addEventListener("abort", forward, { once: true })
      if (ctx.signal.aborted) controller.abort()

      const program = Effect.gen(function* () {
        const info = yield* job.start({
          id: jobID,
          type: "schedule",
          title: task.title ?? `${task.commandKind}: ${task.command}`,
          metadata: { scheduleID: task.id, runID: run.id },
          run: Effect.tryPromise({
            try: () => ctx.runner(task, controller.signal),
            catch: (error) => error,
          }).pipe(
            Effect.tap((value) =>
              Effect.sync(() => {
                result = value
              }),
            ),
            Effect.map((value) => value.output ?? ""),
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                controller.abort()
                result ??= { exitCode: CANCELLED_EXIT, cancelled: true, error: "cancelled" }
              }),
            ),
          ),
        })
        const waited = yield* job.wait({ id: info.id })
        return waited.info
      }).pipe(Effect.ensuring(Effect.sync(() => ctx.signal.removeEventListener("abort", forward))))

      const info = yield* program
      if (result) return result
      if (info?.status === "cancelled") return { exitCode: CANCELLED_EXIT, cancelled: true, error: "cancelled" }
      if (info?.status === "error") return { exitCode: 1, error: info.error ?? "background job failed" }
      return { exitCode: 0, output: info?.output }
    })
}

/** The job id a scheduled run uses, exposed so `/schedule cancel` can stop it. */
export function backgroundJobID(task: Pick<ScheduleTask, "id">): string {
  return `schedule:${task.id}`
}
