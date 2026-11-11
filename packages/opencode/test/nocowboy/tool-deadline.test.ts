import { afterEach, describe, expect, test } from "bun:test"
import { Effect, Exit } from "effect"
import { ToolBusy } from "@/nocowboy/session/tool-busy"
import {
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  ToolDeadline,
  ToolDeadlineError,
  resolveTimeout,
} from "@/nocowboy/session/tool-deadline"

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const savedTimeout = process.env.NOCOWBOY_TOOL_TIMEOUT_MS

afterEach(() => {
  if (savedTimeout === undefined) delete process.env.NOCOWBOY_TOOL_TIMEOUT_MS
  else process.env.NOCOWBOY_TOOL_TIMEOUT_MS = savedTimeout
  ToolBusy.reset()
})

describe("resolveTimeout", () => {
  test("uses per-tool defaults, never an infinite deadline for an effectful tool", () => {
    expect(resolveTimeout("worktree")).toBe(30 * 60_000)
    expect(resolveTimeout("completion_audit")).toBe(65 * 60_000)
    expect(resolveTimeout("bash")).toBe(20 * 60_000)
    expect(resolveTimeout("some_new_tool")).toBe(DEFAULT_TIMEOUT_MS)
    // Interactive waits are bounded by the human, not by the harness.
    expect(resolveTimeout("question")).toBe(0)
    expect(resolveTimeout("suggest")).toBe(0)
    // A 0 in config cannot make an effectful tool unbounded.
    expect(resolveTimeout("glob", { experimental: { tool_timeout_ms: 0 } })).toBe(DEFAULT_TIMEOUT_MS)
  })

  test("honours per-tool config, then env, then global config, and caps huge values", () => {
    expect(resolveTimeout("glob", { experimental: { tool_timeout_by_tool: { glob: 5_000 } } })).toBe(5_000)
    process.env.NOCOWBOY_TOOL_TIMEOUT_MS = "7500"
    expect(resolveTimeout("glob")).toBe(7_500)
    delete process.env.NOCOWBOY_TOOL_TIMEOUT_MS
    expect(resolveTimeout("glob", { experimental: { tool_timeout_ms: 9_000 } })).toBe(9_000)
    expect(resolveTimeout("glob", { experimental: { tool_timeout_by_tool: { glob: MAX_TIMEOUT_MS * 10 } } })).toBe(
      MAX_TIMEOUT_MS,
    )
  })
})

describe("ToolDeadline.run", () => {
  test("returns a fast result untouched", async () => {
    const result = await Effect.runPromise(
      ToolDeadline.run({ tool: "probe", timeoutMs: 1_000, effect: Effect.succeed("ok") }),
    )
    expect(result).toBe("ok")
  })

  test("fails with a typed deadline error and fires onExpire exactly once", async () => {
    const controller = new AbortController()
    let expired = 0
    const exit = await Effect.runPromiseExit(
      ToolDeadline.run({
        tool: "probe",
        timeoutMs: 1_000,
        onExpire: (error) => {
          expired += 1
          controller.abort(error)
        },
        effect: Effect.never,
      }),
    )
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      const error = exit.cause
      expect(String(error)).toContain("probe")
    }
    expect(expired).toBe(1)
    expect(controller.signal.aborted).toBe(true)
  })

  test("the deadline aborts the tool's signal before failing", async () => {
    const controller = new AbortController()
    let observed = false
    controller.signal.addEventListener("abort", () => {
      observed = true
    })
    await Effect.runPromiseExit(
      ToolDeadline.run({
        tool: "probe",
        timeoutMs: 1_000,
        onExpire: (error) => controller.abort(error),
        effect: Effect.never,
      }),
    )
    expect(observed).toBe(true)
  })

  test("is a ToolDeadlineError with an actionable message", () => {
    const error = new ToolDeadlineError({ tool: "worktree", timeoutMs: 60_000, startedAt: Date.now() })
    expect(ToolDeadline.isToolDeadlineError(error)).toBe(true)
    expect(error.message).toContain("worktree")
    expect(error.message).toContain("deadline")
    expect(error.timeoutMs).toBe(60_000)
  })
})

describe("ToolBusy lease", () => {
  test("expires without a heartbeat, so a hung tool trips the watchdog", async () => {
    ToolBusy.enter("ses_lease", 1_000)
    expect(ToolBusy.isBusy("ses_lease")).toBe(true)
    await sleep(1_100)
    expect(ToolBusy.isBusy("ses_lease")).toBe(false)
    expect(ToolBusy.leaseRemainingMs("ses_lease")).toBe(0)
  })

  test("a heartbeat refreshes the lease", async () => {
    ToolBusy.enter("ses_beat", 1_000)
    await sleep(700)
    ToolBusy.touch("ses_beat")
    await sleep(700)
    // Without the touch this would already be expired at 1.4s.
    expect(ToolBusy.isBusy("ses_beat")).toBe(true)
    await sleep(400)
    expect(ToolBusy.isBusy("ses_beat")).toBe(false)
  })

  test("leave releases immediately; nested tools keep the lease", () => {
    ToolBusy.enter("ses_nested", 1_000)
    ToolBusy.enter("ses_nested", 1_000)
    ToolBusy.leave("ses_nested")
    expect(ToolBusy.isBusy("ses_nested")).toBe(true)
    ToolBusy.leave("ses_nested")
    expect(ToolBusy.isBusy("ses_nested")).toBe(false)
  })
})
