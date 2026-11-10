// The 2026-11-10 loop: a custom goal re-injected its condition every turn, the
// judge read "ran the tests again" as progress, and the session spun for tens
// of turns on work that was already finished. These are the guards that make
// that shape impossible to repeat: the repository is the evidence, and a stale
// fingerprint or an identical report stops the run.

import { describe, expect, it } from "bun:test"
import {
  CUSTOM_GOAL_WALL_MS,
  PROGRESS_STALL_LIMIT,
  REPEATED_FINAL_LIMIT,
  collectProgress,
  evidenceText,
  fingerprint,
  normalizeFinal,
  repeatedFinals,
  sameProgress,
  snapshot,
  wallClockExhausted,
} from "@/nocowboy/session/goal-liveness"

describe("progress fingerprint", () => {
  it("is stable for the same head and status, and changes with either", () => {
    const base = fingerprint("abc123", " M src/a.ts\n")
    expect(base).toBe(fingerprint("abc123", " M src/a.ts\n"))
    expect(base).not.toBe(fingerprint("def456", " M src/a.ts\n"))
    expect(base).not.toBe(fingerprint("abc123", " M src/b.ts\n"))
    expect(base).toHaveLength(16)
  })

  it("counts changed paths from porcelain output", () => {
    const progress = snapshot("abc123", " M a.ts\n?? b.ts\n\n")
    expect(progress.head).toBe("abc123")
    expect(progress.changed).toBe(2)
    expect(progress.fingerprint).toBe(fingerprint("abc123", " M a.ts\n?? b.ts\n\n"))
  })
})

describe("sameProgress", () => {
  it("never stalls on the first observation", () => {
    expect(sameProgress(undefined, "f1")).toEqual({ fingerprint: "f1", count: 1, stalled: false })
  })

  it("stalls after the configured number of identical turns", () => {
    let state = sameProgress(undefined, "f1")
    state = sameProgress(state, "f1")
    expect(state.stalled).toBe(false)
    state = sameProgress(state, "f1")
    expect(state.count).toBe(PROGRESS_STALL_LIMIT)
    expect(state.stalled).toBe(true)
  })

  it("resets the count when the repository changes", () => {
    let state = sameProgress(undefined, "f1")
    state = sameProgress(state, "f1")
    state = sameProgress(state, "f2")
    expect(state).toEqual({ fingerprint: "f2", count: 1, stalled: false })
  })
})

describe("repeatedFinals", () => {
  it("ignores whitespace and case when comparing reports", () => {
    expect(normalizeFinal("  Tests PASS\n")).toBe("tests pass")
    expect(repeatedFinals(["Tests pass", "tests  PASS", "TESTS pass"])).toBe(true)
  })

  it("does not stop on fewer than the limit, or on a changed report", () => {
    expect(repeatedFinals(["same", "same"])).toBe(false)
    expect(repeatedFinals(["one", "two", "three"])).toBe(false)
    expect(repeatedFinals(["same", "same", "new evidence"])).toBe(false)
  })

  it("ignores empty finals", () => {
    expect(repeatedFinals(["", "", ""])).toBe(false)
  })

  it("uses the documented limit", () => {
    expect(REPEATED_FINAL_LIMIT).toBe(3)
  })
})

describe("wallClockExhausted", () => {
  it("applies only to an autopilot goal without a roadmap", () => {
    const now = 10_000_000
    expect(wallClockExhausted({ createdAt: 0, now, auto: true, roadmap: false })).toBe(true)
    expect(wallClockExhausted({ createdAt: 0, now, auto: true, roadmap: true })).toBe(false)
    expect(wallClockExhausted({ createdAt: 0, now, auto: false, roadmap: false })).toBe(false)
  })

  it("respects the limit and a custom cap", () => {
    expect(wallClockExhausted({ createdAt: 0, now: CUSTOM_GOAL_WALL_MS - 1, auto: true, roadmap: false })).toBe(false)
    expect(wallClockExhausted({ createdAt: 0, now: 5_000, auto: true, roadmap: false, limit: 5_000 })).toBe(true)
  })
})

describe("collectProgress / evidenceText", () => {
  it("reads head and status through the injected git runner", () => {
    const calls: string[][] = []
    const progress = collectProgress("/repo", (args) => {
      calls.push([...args])
      if (args[0] === "rev-parse") return "abc123\n"
      return " M a.ts\n"
    })
    expect(progress).toEqual({ fingerprint: fingerprint("abc123", " M a.ts\n"), head: "abc123", changed: 1 })
    expect(calls).toEqual([
      ["rev-parse", "--short", "HEAD"],
      ["status", "--porcelain"],
    ])
  })

  it("returns undefined when git fails, and the evidence says so", () => {
    expect(collectProgress("/repo", () => undefined)).toBeUndefined()
    expect(evidenceText(undefined)).toContain("unavailable")
  })

  it("renders the measured state for the continuation and the judge", () => {
    const text = evidenceText(snapshot("abc123", " M a.ts\n?? b.ts\n"))
    expect(text).toContain("HEAD abc123")
    expect(text).toContain("2 changed path(s)")
  })
})
