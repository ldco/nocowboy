// The session retry policy must consult the shared provider governor on a 429:
// the wait is the governor's jittered backoff, the budget is bounded, and the
// fourth 429 stops the schedule instead of starting another retry storm.

import { describe, expect, it } from "bun:test"
import { Duration, Effect, Exit, Schedule, Schema } from "effect"
import { SessionRetry } from "../../../src/session/retry"
import { MessageV2 } from "../../../src/session/message-v2"
import { createProviderGovernor } from "../../../src/nocowboy/governor/provider"

const LIMITS = {
  providerConcurrency: 6,
  providerPerHour: 100,
  providerMaxRetries: 3,
  providerBaseBackoffMs: 100,
  providerMaxBackoffMs: 1_000,
}

function rateLimitError(): MessageV2.APIError {
  return Schema.decodeUnknownSync(MessageV2.APIError.Schema)(
    new MessageV2.APIError({
      message: "rate limited",
      isRetryable: true,
      statusCode: 429,
      responseHeaders: { "retry-after-ms": "0" },
    }).toObject(),
  )
}

function policy(governor: ReturnType<typeof createProviderGovernor>, next: number[]) {
  return SessionRetry.policy({
    provider: "deepseek",
    parse: (error) => Schema.decodeUnknownSync(MessageV2.APIError.Schema)(error),
    set: (info) =>
      Effect.sync(() => {
        next.push(info.next - Date.now())
      }),
    governor,
  })
}

describe("session.retry + provider governor", () => {
  it("uses the governor's jittered backoff and stops at the budget", async () => {
    const governor = createProviderGovernor({ limits: LIMITS, now: () => 0, jitter: () => 0 })
    const next: number[] = []
    const error = rateLimitError()

    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const step = yield* Schedule.toStepWithMetadata(policy(governor, next))
        const durations: number[] = []
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const meta = yield* step(error)
          durations.push(Math.round(Duration.toMillis(meta.duration)))
        }
        const fourth = yield* Effect.exit(step(error))
        return { durations, stopped: Exit.isFailure(fourth) }
      }),
    )

    // jitter 0 => factor 0.5: 50, 100, 200 ms.
    expect(outcome.durations).toEqual([50, 100, 200])
    expect(outcome.stopped).toBe(true)
    expect(governor.incidents.filter((incident) => !incident.exhausted)).toHaveLength(3)
    expect(governor.stats().lastIncident).toMatchObject({ exhausted: true })
    expect(next.every((value) => value >= 0)).toBe(true)
  })

  it("does not record a governor incident for a non-429 error", async () => {
    const governor = createProviderGovernor({ limits: LIMITS, now: () => 0, jitter: () => 0 })
    const next: number[] = []
    const error = Schema.decodeUnknownSync(MessageV2.APIError.Schema)(
      new MessageV2.APIError({ message: "bad gateway", isRetryable: true, statusCode: 502 }).toObject(),
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        const step = yield* Schedule.toStepWithMetadata(policy(governor, next))
        yield* step(error)
      }),
    )
    expect(governor.stats().incidents).toBe(0)
    expect(next).toHaveLength(1)
  })
})
