/**
 * Hard-gate rules for harness health (ADR-014).
 *
 * The gate exists because "survivor stayed at pool/2" was found by hand and
 * shipped as a note. A lost share, a missing watcher, or an occupant at
 * `memory.max` must fail a command, not a sentence in a report.
 */
import { describe, expect, test } from "bun:test"
import { expectedShareMb, violations, type ScopeStatus, type SliceSnapshot } from "@/nocowboy/harness/status"

const MIB = 1024 * 1024
const POOL_MB = 15852
const POOL_BYTES = POOL_MB * MIB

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

function snapshot(scopes: ScopeStatus[], sliceMaxMb: number | undefined = undefined): SliceSnapshot {
  return { slice: "/sys/fs/cgroup/x/harness.slice", sliceMaxMb, sliceCurrentMb: 500, anonSumMb: 200, scopes }
}

describe("expectedShareMb", () => {
  test("divides the pool by live instances", () => {
    expect(expectedShareMb(POOL_BYTES, 1)).toBe(POOL_MB)
    expect(expectedShareMb(POOL_BYTES, 2)).toBe(7926)
    expect(expectedShareMb(POOL_BYTES, 3)).toBe(5284)
  })

  test("has no expectation without a pool or instances", () => {
    expect(expectedShareMb(undefined, 2)).toBeUndefined()
    expect(expectedShareMb(POOL_BYTES, 0)).toBeUndefined()
  })

  test("pins the exact cases that used to drift by 1 MiB", () => {
    // A MiB-rounded pool disagreed with the launcher here: share.ts writes
    // floor(poolBytes / N) and the reader rounds bytes to MiB.
    expect(expectedShareMb(2048 * MIB, 3)).toBe(683)
    expect(expectedShareMb(2048 * MIB, 5)).toBe(410)
  })

  test("matches what the reader sees for every launcher-written share (N=2..6)", () => {
    let drift = 0
    for (let poolBytes = 2 * 1024 * MIB; poolBytes < 64 * 1024 * MIB; poolBytes += 4096) {
      for (let n = 2; n <= 6; n++) {
        const written = Math.floor(poolBytes / n)
        const readBackMb = Math.round(written / MIB)
        if (expectedShareMb(poolBytes, n) !== readBackMb) drift++
      }
    }
    expect(drift).toBe(0)
  })
})

describe("violations", () => {
  test("a healthy single instance passes", () => {
    expect(violations(snapshot([scope({ highMb: POOL_MB })]), POOL_BYTES)).toEqual([])
  })

  test("a healthy pair passes", () => {
    expect(violations(snapshot([scope(), scope({ scope: "run-b.scope" })]), POOL_BYTES)).toEqual([])
  })

  test("a pair at the byte-exact share passes (no rounding false FAIL)", () => {
    const pool = 2048 * MIB
    const shareMb = Math.round(Math.floor(pool / 2) / MIB)
    const pair = [scope({ highMb: shareMb }), scope({ scope: "run-b.scope", highMb: shareMb })]
    expect(violations(snapshot(pair), pool)).toEqual([])
  })

  test("a lost share fails — the exact regression that shipped as a note", () => {
    const single = violations(snapshot([scope({ highMb: 7926 })]), POOL_BYTES)
    expect(single).toHaveLength(1)
    expect(single[0]).toContain(`expected ${POOL_MB} MiB for 1 live instance(s)`)
  })

  test("the share check works while slice memory.max is unset (ADR-014 removed the cap)", () => {
    // ADR-016 fixes the vacuous gate: the old rule derived the expected share
    // from slice memory.max, which is now unset, so the check never ran.
    const found = violations(snapshot([scope({ highMb: 7926 })]), POOL_BYTES)
    expect(found).toHaveLength(1)
    expect(found[0]).toContain("memory.high=7926")
  })

  test("a live scope without a watcher fails", () => {
    const found = violations(snapshot([scope({ highMb: POOL_MB, watcher: false })]), POOL_BYTES)
    expect(found.some((line) => line.includes("without a PSI watcher"))).toBe(true)
  })

  test("memory.max does not participate in the gate any more", () => {
    const found = violations(snapshot([scope({ highMb: POOL_MB, anonMb: POOL_MB, maxMb: POOL_MB })]), POOL_BYTES)
    expect(found).toEqual([])
  })

  test("an orphan scope is not a live instance and cannot fail the gate", () => {
    const orphan = scope({ scope: "run-orphan.scope", supervisor: false, watcher: false, highMb: 6144, maxMb: 18432 })
    expect(violations(snapshot([scope({ highMb: POOL_MB }), orphan]), POOL_BYTES)).toEqual([])
  })
})
