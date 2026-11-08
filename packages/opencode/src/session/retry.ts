import type { NamedError } from "@nocowboy/core/util/error"
import { Cause, Clock, Duration, Effect, Schedule } from "effect"
import { MessageV2 } from "./message-v2"
import { isNocowboyError } from "@/nocowboy/errors"
import { isStreamIdleFailure, STREAM_IDLE_RETRY_MESSAGE } from "@/nocowboy/session/stream-idle"
import { SessionNetwork } from "./network"
import { iife } from "@/util/iife"
import { isRecord } from "@/util/record"
import { malformedToolCallData, type MalformedToolCall } from "./malformed-toolcall"
import { sharedProviderGovernor, type ProviderGovernor } from "@/nocowboy/governor/provider"

export type Err = ReturnType<NamedError["toObject"]>

export type RetryReason = string & {}

export type Retryable = {
  message: string
  action?: {
    reason: RetryReason
    provider: string
    title: string
    message: string
    label: string
    link?: string
  }
}

export const RETRY_INITIAL_DELAY = 2000
export const RETRY_BACKOFF_FACTOR = 2
export const RETRY_MAX_DELAY_NO_HEADERS = 30_000 // 30 seconds
export const RETRY_MAX_DELAY = 2_147_483_647 // max 32-bit signed integer for setTimeout

/**
 * Retryable reason for a tool call that arrived in a shape the engine could not
 * parse. Unlike a rate limit this is not solved by sending the same request
 * again: the session layer turns it into a corrective re-prompt ("return the
 * tool call in the correct format"). The reason is still a first-class retry
 * reason so telemetry, the UI and any caller of `retryable()` can name it.
 */
export const MALFORMED_TOOL_CALL_REASON = "malformed-tool-call" as RetryReason
export const MALFORMED_TOOL_CALL_MESSAGE = "Malformed tool call — asking the model to correct its format"

export function malformedToolCall(input: {
  malformed: MalformedToolCall
  attempt: number
  max: number
  provider: string
}): Retryable {
  const tool = input.malformed.tool ? ` for "${input.malformed.tool}"` : ""
  return {
    message: `${MALFORMED_TOOL_CALL_MESSAGE} (attempt ${input.attempt}/${input.max}, ${input.malformed.reason}${tool})`,
    action: {
      reason: MALFORMED_TOOL_CALL_REASON,
      provider: input.provider,
      title: "Malformed tool call",
      message: input.malformed.detail,
      label: "Retrying with a format correction",
    },
  }
}

function cap(ms: number) {
  return Math.min(ms, RETRY_MAX_DELAY)
}

export function delay(attempt: number, error?: MessageV2.APIError) {
  if (error) {
    const headers = error.data.responseHeaders
    if (headers) {
      const retryAfterMs = headers["retry-after-ms"]
      if (retryAfterMs) {
        const parsedMs = Number.parseFloat(retryAfterMs)
        if (!Number.isNaN(parsedMs)) {
          return cap(parsedMs)
        }
      }

      const retryAfter = headers["retry-after"]
      if (retryAfter) {
        const parsedSeconds = Number.parseFloat(retryAfter)
        if (!Number.isNaN(parsedSeconds)) {
          // convert seconds to milliseconds
          return cap(Math.ceil(parsedSeconds * 1000))
        }
        // Try parsing as HTTP date format
        const parsed = Date.parse(retryAfter) - Date.now()
        if (!Number.isNaN(parsed) && parsed > 0) {
          return cap(Math.ceil(parsed))
        }
      }

      return cap(RETRY_INITIAL_DELAY * Math.pow(RETRY_BACKOFF_FACTOR, attempt - 1))
    }
  }

  return cap(Math.min(RETRY_INITIAL_DELAY * Math.pow(RETRY_BACKOFF_FACTOR, attempt - 1), RETRY_MAX_DELAY_NO_HEADERS))
}

export function retryable(error: Err, _provider?: string): Retryable | undefined {
  // context overflow errors should not be retried
  if (MessageV2.ContextOverflowError.isInstance(error)) return undefined

  // A silently stalled provider (headers delivered, then no SSE event for the
  // whole idle window) is transient: the stream-idle watchdog aborted the
  // request, so re-issue it instead of halting the session. Checked before the
  // APIError branch because the stall arrives as a plain NamedError.Unknown and
  // must be recognized regardless of how the provider wraps it.
  const stallMessage = isRecord(error.data) ? error.data.message : undefined
  if (isStreamIdleFailure(stallMessage)) return { message: STREAM_IDLE_RETRY_MESSAGE }

  // A malformed tool call is handled by the session processor (corrective
  // re-prompt) but must remain recognizable to the generic retry policy.
  const malformed = malformedToolCallData(error)
  if (malformed) {
    return {
      message: `${MALFORMED_TOOL_CALL_MESSAGE} (${malformed.reason})`,
      action: {
        reason: MALFORMED_TOOL_CALL_REASON,
        provider: _provider ?? "unknown",
        title: "Malformed tool call",
        message: malformed.detail,
        label: "Retrying with a format correction",
      },
    }
  }

  if (MessageV2.APIError.isInstance(error)) {
    const status = error.data.statusCode
    if (isNocowboyError(error)) return undefined

    // 5xx errors are transient server failures and should always be retried,
    // even when the provider SDK doesn't explicitly mark them as retryable.
    if (!error.data.isRetryable && !(status !== undefined && status >= 500)) return undefined

    // the same capped model is futile and the backoff loop cannot be broken by switching models in the chat selector
    // because the retry loop holds a stale model ref.
    if (error.data.responseBody?.includes("FreeUsageLimitError")) return undefined
    return { message: error.data.message.includes("Overloaded") ? "Provider is overloaded" : error.data.message }
  }

  // Check for rate limit patterns in plain text error messages
  const msg = isRecord(error.data) ? error.data.message : undefined
  if (typeof msg === "string") {
    const lower = msg.toLowerCase()
    if (
      lower.includes("rate increased too quickly") ||
      lower.includes("rate limit") ||
      lower.includes("too many requests")
    ) {
      return { message: msg }
    }
  }

  const json = parseJSON(msg)
  if (!json || typeof json !== "object") return undefined
  const code = typeof json.code === "string" ? json.code : ""

  if (json.type === "error" && json.error?.type === "too_many_requests") {
    return { message: "Too Many Requests" }
  }
  if (code.includes("exhausted") || code.includes("unavailable")) {
    return { message: "Provider is overloaded" }
  }
  if (json.type === "error" && typeof json.error?.code === "string" && json.error.code.includes("rate_limit")) {
    return { message: "Rate Limited" }
  }
  return undefined
}

function parseJSON(value: unknown) {
  return iife(() => {
    try {
      if (typeof value !== "string") return undefined
      return JSON.parse(value)
    } catch {
      return undefined
    }
  })
}

export function policy(opts: {
  provider: string
  parse: (error: unknown) => Err
  set: (input: { attempt: number; message: string; action?: Retryable["action"]; next: number }) => Effect.Effect<void>
  limit?: number
  offline?: (input: { error: unknown; message: string }) => Effect.Effect<"retry" | "blocked" | "aborted">
  /** Test seam: share rate-limit state with a private governor. */
  governor?: Pick<ProviderGovernor, "noteRateLimit">
}) {
  return Schedule.fromStepWithMetadata(
    Effect.succeed((meta: Schedule.InputMetadata<unknown>) => {
      if (opts.limit !== undefined && meta.attempt > opts.limit) {
        return Cause.done(meta.attempt)
      }

      const error = opts.parse(meta.input)
      const retry = retryable(error, opts.provider)
      if (!retry) return Cause.done(meta.attempt)
      return Effect.gen(function* () {
        if (opts.offline && SessionNetwork.disconnected(meta.input)) {
          const result = yield* opts.offline({
            error: meta.input,
            message: SessionNetwork.message(meta.input),
          })
          if (result !== "retry") {
            return yield* Cause.done(meta.attempt)
          }
          yield* opts.set({ attempt: 0, message: "Reconnected", next: Date.now() })
          return [0, Duration.zero] as [number, Duration.Duration]
        }

        // 429s are shared across every session: one provider bucket, one
        // cooldown. The governor bounds the retry budget *per window*, so a
        // wide run cannot turn a rate limit into a retry storm.
        const apiError = MessageV2.APIError.isInstance(error) ? error : undefined
        const status = apiError?.data.statusCode
        const rateLimited = status === 429 || /rate limit|too many requests|too_many_requests/i.test(retry.message)
        let governorWait = 0
        if (rateLimited) {
          const governor = opts.governor ?? sharedProviderGovernor()
          const backoff = governor.noteRateLimit({
            provider: opts.provider,
            ...(status !== undefined ? { status } : {}),
            message: retry.message,
            attempt: meta.attempt,
          })
          if (backoff.exhausted) return yield* Cause.done(meta.attempt)
          governorWait = backoff.waitMs
        }
        const wait = Math.max(delay(meta.attempt, apiError), governorWait)
        const now = yield* Clock.currentTimeMillis
        yield* opts.set({
          attempt: meta.attempt,
          message: retry.message,
          action: retry.action,
          next: now + wait,
        })
        return [meta.attempt, Duration.millis(wait)] as [number, Duration.Duration]
      })
    }),
  )
}

export * as SessionRetry from "./retry"
