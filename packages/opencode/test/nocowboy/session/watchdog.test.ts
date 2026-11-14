import { afterEach, describe, expect, test } from "bun:test"
import {
  subagentMaxRuntimeMs,
  subagentStallTimeoutMs,
  streamFirstEventTimeoutMs,
  streamIdleTimeoutMs,
  toolHeartbeatIntervalMs,
  toolHeartbeatMaxMs,
} from "@/nocowboy/session/watchdog"

const flags = {} as Parameters<typeof streamIdleTimeoutMs>[0]["flags"]
const config = { experimental: {} } as Parameters<typeof streamIdleTimeoutMs>[0]["config"]

describe("watchdog timeout resolution", () => {
  test("falls back to ADR-013 liveness budgets, not ten-minute patience", () => {
    expect(streamIdleTimeoutMs({ flags, config })).toBe(120_000)
    expect(streamFirstEventTimeoutMs({ flags, config })).toBe(90_000)
    expect(subagentStallTimeoutMs({ flags, config })).toBe(180_000)
    expect(subagentMaxRuntimeMs({ flags, config })).toBe(0)
  })

  test("the first-event budget is not longer than the idle budget", () => {
    // A first token that never arrives is the same failure as a stream that
    // dies, and it must not get a longer grace period than a live one.
    expect(streamFirstEventTimeoutMs({ flags, config })).toBeLessThanOrEqual(
      streamIdleTimeoutMs({ flags, config }),
    )
  })

  test("env flags override config, 0 disables", () => {
    const flags0 = { streamIdleTimeoutMs: 0, subagentStallTimeoutMs: 0 } as typeof flags
    const cfg = { experimental: { stream_idle_timeout_ms: 1234, subagent_stall_timeout_ms: 4321 } } as typeof config
    expect(streamIdleTimeoutMs({ flags: flags0, config: cfg })).toBe(0)
    expect(subagentStallTimeoutMs({ flags: flags0, config: cfg })).toBe(0)
  })

  test("config is used when the flag is unset", () => {
    const cfg = { experimental: { stream_idle_timeout_ms: 1234, subagent_stall_timeout_ms: 4321 } } as typeof config
    expect(streamIdleTimeoutMs({ flags, config: cfg })).toBe(1234)
    expect(subagentStallTimeoutMs({ flags, config: cfg })).toBe(4321)
  })
})

describe("toolHeartbeatIntervalMs", () => {
  test("is disabled when the stall watchdog is disabled", () => {
    expect(toolHeartbeatIntervalMs(0)).toBe(0)
  })

  test("stays above the 1s Activity throttle and below 60s", () => {
    // max(1000, floor(stall/3))
    expect(toolHeartbeatIntervalMs(1_500)).toBe(1_000)
    // min(60000, floor(stall/3))
    expect(toolHeartbeatIntervalMs(180_000)).toBe(60_000)
    expect(toolHeartbeatIntervalMs(30_000)).toBe(10_000)
  })
})

describe("toolHeartbeatMaxMs (ADR-027: a running tool is progress)", () => {
  const saved = process.env.NOCOWBOY_TOOL_TIMEOUT_MS
  afterEach(() => {
    if (saved === undefined) delete process.env.NOCOWBOY_TOOL_TIMEOUT_MS
    else process.env.NOCOWBOY_TOOL_TIMEOUT_MS = saved
  })

  test("is bounded by the tool deadline, not the stall window", () => {
    delete process.env.NOCOWBOY_TOOL_TIMEOUT_MS
    // A tool actively executing must not be cancelled at the subagent stall
    // window: its own ToolDeadline is the runaway bound (merge verify, long build).
    expect(toolHeartbeatMaxMs({ tool: "review_verdict", stallMs: 180_000 })).toBe(20 * 60 * 1000)
    expect(toolHeartbeatMaxMs({ tool: "task", stallMs: 180_000 })).toBe(60 * 60 * 1000)
  })

  test("a tool without a deadline (interactive) keeps the stall window", () => {
    delete process.env.NOCOWBOY_TOOL_TIMEOUT_MS
    // Their wait belongs to the human; the historical stall bound stays.
    expect(toolHeartbeatMaxMs({ tool: "question", stallMs: 180_000 })).toBe(180_000)
    expect(toolHeartbeatMaxMs({ tool: "suggest", stallMs: 180_000 })).toBe(180_000)
  })

  test("a per-tool config override wins (and is env-independent)", () => {
    delete process.env.NOCOWBOY_TOOL_TIMEOUT_MS
    expect(
      toolHeartbeatMaxMs({
        tool: "review_verdict",
        stallMs: 180_000,
        sources: { experimental: { tool_timeout_by_tool: { review_verdict: 900_000 } } },
      }),
    ).toBe(900_000)
  })
})
