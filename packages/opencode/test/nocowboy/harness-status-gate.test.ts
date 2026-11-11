/**
 * Hard-gate rules for harness health (ADR-014).
 *
 * The gate exists because "survivor stayed at pool/2" was found by hand and
 * shipped as a note. A lost share, a missing watcher, or an occupant at
 * `memory.max` must fail a command, not a sentence in a report.
 */
import { describe, expect, test } from "bun:test"
import { expectedShareMb, violations, type ScopeStatus, type SliceSnapshot } from "@/nocowboy/harness/status"

function scope(overrides: Partial<ScopeStatus> = {}): ScopeStatus {
  return {
    scope: "run-a.scope",
    pids: 3,
    supervisor: true,
    watcher: true,
    anonMb: 100,
    highMb: 7926,
    maxMb: 15852,
    swapMb: 7926,
    warnings: [],
    ...overrides,
  }
}

function snapshot(scopes: ScopeStatus[], sliceMaxMb = 15852): SliceSnapshot {
  return { slice: "/sys/fs/cgroup/x/harness.slice", sliceMaxMb, sliceCurrentMb: 500, anonSumMb: 200, scopes }
}

describe("expectedShareMb", () => {
  test("divides the pool by live instances", () => {
    expect(expectedShareMb(15852, 1)).toBe(15852)
    expect(expectedShareMb(15852, 2)).toBe(7926)
    expect(expectedShareMb(15852, 3)).toBe(5284)
  })

  test("has no expectation without a pool or instances", () => {
    expect(expectedShareMb(undefined, 2)).toBeUndefined()
    expect(expectedShareMb(15852, 0)).toBeUndefined()
  })
})

describe("violations", () => {
  test("a healthy single instance passes", () => {
    expect(violations(snapshot([scope({ highMb: 15852 })], 15852))).toEqual([])
  })

  test("a healthy pair passes", () => {
    expect(violations(snapshot([scope(), scope({ scope: "run-b.scope" })]))).toEqual([])
  })

  test("a lost share fails — the exact regression that shipped as a note", () => {
    const found = violations(
      snapshot([scope({ scope: "run-survivor.scope", highMb: 7926 }), scope({ scope: "run-b.scope" })], 15852),
    )
    // Both at 7926 is fine for a pair; simulate the survivor-on-old-share case.
    expect(found).toEqual([])
    const single = violations(snapshot([scope({ highMb: 7926 })], 15852))
    expect(single).toHaveLength(1)
    expect(single[0]).toContain("expected 15852 MiB for 1 live instance(s)")
  })

  test("a live scope without a watcher fails", () => {
    const found = violations(snapshot([scope({ highMb: 15852, watcher: false })], 15852))
    expect(found.some((line) => line.includes("without a PSI watcher"))).toBe(true)
  })

  test("memory.max does not participate in the gate any more", () => {
    // There is no hard cap anywhere; anon sitting at the old max value is a
    // throttle, not a violation.
    const found = violations(snapshot([scope({ highMb: 15852, anonMb: 15852, maxMb: 15852 })], 15852))
    expect(found).toEqual([])
  })

  test("an orphan scope is not a live instance and cannot fail the gate", () => {
    const orphan = scope({ scope: "run-orphan.scope", supervisor: false, watcher: false, highMb: 6144, maxMb: 18432 })
    expect(violations(snapshot([scope({ highMb: 15852 }), orphan], 15852))).toEqual([])
  })
})
