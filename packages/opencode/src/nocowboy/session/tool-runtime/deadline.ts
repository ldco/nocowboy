import { Cause, Effect, Exit } from "effect"
import type { ToolExecutionOptions } from "ai"
import * as Log from "@nocowboy/core/util/log"
import { PartID } from "@/session/schema"
import { ToolDeadline, ToolDeadlineError, isToolDeadlineError } from "@/nocowboy/session/tool-deadline"
import * as Checkpoint from "@/session/checkpoint"
import type { Tool } from "@/tool/tool"
import type { ToolRuntime, ToolRuntimeInput } from "./types"

type Tail = Pick<ToolRuntime, "config">

export const toolLog = Log.create({ service: "tool-runtime" })

type Processor = ToolRuntimeInput["processor"]

/** Persist a `timed_out` part — one place decides how an expired call renders. */
export const markTimedOut = (processor: Processor, options: ToolExecutionOptions, error: unknown) =>
  processor.updateToolCall(options.toolCallId, (match) => {
    if (match.state.status !== "running") return match
    const end = Date.now()
    return {
      ...match,
      state: {
        status: "timed_out",
        input: match.state.input,
        error: error instanceof Error ? error.message : String(error),
        timeoutMs: error instanceof ToolDeadlineError ? error.timeoutMs : undefined,
        metadata: match.state.metadata,
        time: { start: match.state.time.start, end },
      },
    }
  })

interface ExitLog {
  tool: string
  sessionID: string
  callID: string
  startedAt: number
  timeoutMs: number
  expired: () => ToolDeadlineError | undefined
}

/**
 * The single exit trace of a tool call. `timed_out` is decided here from the
 * remembered deadline, so a race the tool's own failure wins is still recorded
 * as a timeout rather than a generic error.
 */
function exitLogger(log: ExitLog) {
  return <A, E>(exit: Exit.Exit<A, E>): Effect.Effect<void> =>
    Effect.sync(() => {
      // Every exit but a process death reaches here: the call is no longer an
      // orphan. `started` rows that remain are evidence of a kill between start
      // and this handler.
      Checkpoint.finish(log.callID)
      const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined
      const expired = log.expired()
      const timedOut = expired !== undefined || isToolDeadlineError(failure)
      const error = timedOut
        ? (expired?.message ?? (failure instanceof Error ? failure.message : String(failure)))
        : failure
          ? failure instanceof Error
            ? failure.message
            : String(failure)
          : undefined
      toolLog.info(
        timedOut ? "tool timeout" : "tool end",
        ToolDeadline.lifecycle({
          phase: timedOut ? "timeout" : "end",
          tool: log.tool,
          sessionID: log.sessionID,
          callID: log.callID,
          startedAt: log.startedAt,
          durationMs: Date.now() - log.startedAt,
          timeoutMs: log.timeoutMs,
          ok: Exit.isSuccess(exit),
          ...(error !== undefined ? { error } : {}),
        }),
      )
    })
}

/**
 * Run one tool body under the tool's own wall-clock deadline and persist a
 * typed `timed_out` part when it expires. The deadline aborts the tool through
 * a merged signal, so a direct session cancel reaches it too.
 */
export function runWithDeadline<A, E, R>(params: {
  input: ToolRuntimeInput
  config: Tail["config"]
  context: (args: any, options: ToolExecutionOptions, abort?: AbortSignal) => Tool.Context
  tool: string
  args: any
  options: ToolExecutionOptions
  body: (ctx: Tool.Context) => Effect.Effect<A, E, R>
  cancellation?: AbortSignal
}): Effect.Effect<A, E | ToolDeadlineError, R> {
  const { input, options, tool } = params
  return Effect.gen(function* () {
    const timeoutMs = ToolDeadline.resolveTimeout(tool, yield* params.config.get())
    const controller = new AbortController()
    const signals = [options.abortSignal, controller.signal, params.cancellation].filter(
      (item): item is AbortSignal => item !== undefined,
    )
    const signal = signals.length === 1 ? signals[0]! : AbortSignal.any(signals)
    const ctx = params.context(params.args, options, signal)
    // ADR-017: the checkpoint lands before the tool runs. A process death
    // between here and the exit handler leaves a `started` row, which is the
    // resume point recovery reads instead of a generic interruption.
    Checkpoint.start({
      id: options.toolCallId,
      sessionID: ctx.sessionID,
      messageID: input.processor.message.id,
      partID: options.toolCallId as PartID,
      tool,
      args: params.args,
    })
    const startedAt = Date.now()
    // The deadline aborts the tool, and a well-behaved tool may fail its own
    // effect at the same instant. Remember the deadline so that race is still
    // persisted as `timed_out`, never as a generic tool error.
    let expired: ToolDeadlineError | undefined
    toolLog.info(
      "tool start",
      ToolDeadline.lifecycle({
        phase: "start",
        tool,
        sessionID: ctx.sessionID,
        callID: options.toolCallId,
        startedAt,
        timeoutMs,
      }),
    )
    return yield* ToolDeadline.run({
      tool,
      timeoutMs,
      effect: params.body(ctx),
      onExpire: (error) => {
        expired = error
        controller.abort(error)
      },
    }).pipe(
      Effect.catchCause((cause) => {
        // One place decides the persisted state. `expired` wins the race even
        // when the tool's own abort rejection arrives first.
        const failure = Cause.squash(cause)
        const deadline = expired ?? (isToolDeadlineError(failure) ? failure : undefined)
        if (!deadline) return Effect.failCause(cause)
        return markTimedOut(input.processor, options, deadline).pipe(Effect.andThen(Effect.fail(deadline)))
      }),
      Effect.onExit(
        exitLogger({
          tool,
          sessionID: ctx.sessionID,
          callID: options.toolCallId,
          startedAt,
          timeoutMs,
          expired: () => expired,
        }),
      ),
    )
  })
}
