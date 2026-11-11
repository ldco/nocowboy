/**
 * Memory admission — the no-kill wait (ADR-013).
 *
 * The interesting property is not "it sleeps": it is that the decision to
 * start another LLM step is made at the checkpoint, so nothing observes a clock
 * in the background. These tests drive the clock explicitly and assert that a
 * refusal never becomes a cancellation unless the caller bounded the wait.
 */
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import {
  BASE_BACKOFF_MS,
  DEFAULT_ADMISSION_WAIT_MS,
  MAX_BACKOFF_MS,
  awaitAdmission,
  backoffMs,
  requestRestart,
  waitExhausted,
} from "@/nocowboy/session/memory-admission"
import type { MemoryGuardResult } from "@/nocowboy/budget"

const GiB = 1024 * 1024 * 1024

function guard(ok: boolean, rssMb = 500): MemoryGuardResult {
  return {
    ok,
    evaluation: { status: ok ? "ok" : "exceeded", rssMb, limitMb: 1024, percent: ok ? 48 : 140 },
    headroomMb: ok ? 524 : -400,
    minHeadroomMb: 0,
    system: { totalMb: 31_000, freeMb: 9_000 },
    reason: ok ? undefined : "Memory budget exceeded: refusing to start an LLM step.",
  }
}

/** A clock that advances by the requested sleep, so the wait is instant. */
function harness(responses: MemoryGuardResult[], start = 1_000) {
  let now = start
  let index = 0
  const slept: number[] = []
  const notices: number[] = []
  let relieved = 0
  const input = {
    source: "an LLM step",
    check: () => responses[Math.min(index++, responses.length - 1)]!,
    relieve: () => {
      relieved++
      return Promise.resolve()
    },
    now: () => now,
    sleep: (ms: number) =>
      Effect.sync(() => {
        slept.push(ms)
        now += ms
      }),
    notify: (notice: { waitedMs: number }) =>
      Effect.sync(() => {
        notices.push(notice.waitedMs)
      }),
    noticeEveryMs: 30_000,
  }
  return { input, slept, notices, relieved: () => relieved }
}

describe("backoffMs", () => {
  test("doubles from the base delay and caps", () => {
    expect(backoffMs(0)).toBe(BASE_BACKOFF_MS)
    expect(backoffMs(1)).toBe(BASE_BACKOFF_MS * 2)
    expect(backoffMs(2)).toBe(BASE_BACKOFF_MS * 4)
    expect(backoffMs(10)).toBe(MAX_BACKOFF_MS)
  })

  test("never returns a negative or zero delay", () => {
    expect(backoffMs(-1)).toBe(BASE_BACKOFF_MS)
  })
})

describe("waitExhausted", () => {
  test("an unbounded wait never expires", () => {
    expect(waitExhausted({ elapsedMs: 10 * 60_000, limitMs: 0 })).toBe(false)
  })

  test("a bounded wait expires at the limit, not before", () => {
    expect(waitExhausted({ elapsedMs: 4_999, limitMs: 5_000 })).toBe(false)
    expect(waitExhausted({ elapsedMs: 5_000, limitMs: 5_000 })).toBe(true)
  })
})

describe("awaitAdmission", () => {
  test("admits on the first check without sleeping or relieving", async () => {
    const run = harness([guard(true)])
    const result = await Effect.runPromise(awaitAdmission(run.input))
    expect(result.ok).toBe(true)
    expect(result.checks).toBe(1)
    expect(result.waitedMs).toBe(0)
    expect(run.slept).toEqual([])
    expect(run.relieved()).toBe(0)
    expect(run.notices).toEqual([])
  })

  test("waits through refusals and admits once memory recovers", async () => {
    const run = harness([guard(false), guard(false), guard(true)])
    const result = await Effect.runPromise(awaitAdmission(run.input))
    expect(result.ok).toBe(true)
    expect(result.checks).toBe(3)
    expect(run.slept).toEqual([BASE_BACKOFF_MS, BASE_BACKOFF_MS * 2])
    expect(run.relieved()).toBe(2)
    expect(result.waitedMs).toBe(BASE_BACKOFF_MS + BASE_BACKOFF_MS * 2)
  })

  test("by default waits without a limit — a refusal never cancels the turn", async () => {
    const run = harness([guard(false), guard(false), guard(false), guard(true)])
    const result = await Effect.runPromise(awaitAdmission(run.input))
    expect(result.ok).toBe(true)
    expect(result.checks).toBe(4)
  })

  test("a bounded wait returns a refusal with the last evaluation", async () => {
    const run = harness([guard(false)], 0)
    const result = await Effect.runPromise(awaitAdmission({ ...run.input, limitMs: 3_000 }))
    expect(result.ok).toBe(false)
    expect(result.refusal?.evaluation.limitMb).toBe(1024)
    expect(result.waitedMs).toBeGreaterThanOrEqual(3_000)
  })

  test("announces the wait once and then no more often than the throttle", async () => {
    // 1+2+4+8+16 = 31 s of waiting. The first notice fires at t=0, the next
    // only at/after 30 s — that is the 6th refusal, which is why one more
    // refusal precedes the admission.
    const run = harness([
      guard(false),
      guard(false),
      guard(false),
      guard(false),
      guard(false),
      guard(false),
      guard(true),
    ])
    const result = await Effect.runPromise(awaitAdmission(run.input))
    expect(result.ok).toBe(true)
    expect(run.notices.length).toBe(2)
    expect(run.notices[0]).toBe(0)
    expect(run.notices[1]).toBeGreaterThanOrEqual(30_000)
  })

  test("a throwing relief action does not abort the wait", async () => {
    const run = harness([guard(false), guard(true)])
    const result = await Effect.runPromise(
      awaitAdmission({
        ...run.input,
        relieve: () => Promise.reject(new Error("relief boom")),
      }),
    )
    expect(result.ok).toBe(true)
    expect(result.checks).toBe(2)
  })
})

describe("bounded by default (review finding 2)", () => {
  test("the default wait is finite, so a stuck budget cannot freeze a turn", () => {
    expect(DEFAULT_ADMISSION_WAIT_MS).toBe(10 * 60_000)
  })

  test("without limitMs it gives up after the default window", async () => {
    const run = harness([guard(false)])
    const result = await Effect.runPromise(awaitAdmission(run.input))
    expect(result.ok).toBe(false)
    expect(result.waitedMs).toBeGreaterThanOrEqual(DEFAULT_ADMISSION_WAIT_MS)
    expect(result.refusal).toBeDefined()
  })

  test("limitMs: 0 is the explicit unbounded opt-in", async () => {
    const run = harness([guard(false), guard(false), guard(true)])
    const result = await Effect.runPromise(awaitAdmission({ ...run.input, limitMs: 0 }))
    expect(result.ok).toBe(true)
    expect(result.checks).toBe(3)
  })
})

describe("requestRestart", () => {
  test("asks the process to restart with SIGTERM", () => {
    const signals: string[] = []
    requestRestart("test reason", (signal) => {
      signals.push(signal)
    })
    expect(signals).toEqual(["SIGTERM"])
  })

  test("a failing kill is logged, not thrown", () => {
    expect(() =>
      requestRestart("test reason", () => {
        throw new Error("no such process")
      }),
    ).not.toThrow()
  })
})
