// The pool fills every free slot; the touch map only forbids real conflicts.
//
// The old admission was `Autopilot.batch`, which returns the FIRST
// non-overlapping window. A correct window is not a full pool: PM4 ran width 8
// with five claims and three idle slots while seven items were ready. These
// tests pin the pairwise question the pool actually asks.

import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  emptySlotPool,
  readSlotPool,
  writeSlotPool,
} from "@/nocowboy/roadmap/slot-pool"
import { conflictSet, buildTouchMap } from "@/nocowboy/roadmap/touch-map"
import { selectAdmission } from "@/nocowboy/roadmap/pool-admission"
import { Autopilot } from "@/nocowboy/session/autopilot"

const roots: string[] = []
function tmpRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-pool-admission-"))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const VERIFIED = [{ type: "cmd", command: "true" }]

function summaryOf(rows: Array<{ id: string; status?: string; depends_on?: string[] }>): Autopilot.RoadmapSummary {
  return Autopilot.roadmapSummaryFrom({
    features: rows.map((row) => ({ verify: VERIFIED, ...row })),
  })
}

function claimedState(ids: string[], width: number, at: string) {
  return { ...emptySlotPool(width, at), claims: ids.map((id) => ({ id, claimedAt: at })) }
}

describe("selectAdmission", () => {
  it("fills the free slots in roadmap order", () => {
    expect(
      selectAdmission({ ready: ["a", "b", "c", "d"], active: [], width: 3, conflicts: {} }),
    ).toEqual(["a", "b", "c"])
  })

  it("skips an item that conflicts with a live claim", () => {
    expect(
      selectAdmission({ ready: ["a", "b", "c"], active: ["x"], width: 3, conflicts: { a: ["x"] } }),
    ).toEqual(["b", "c"])
  })

  it("skips an item that conflicts with one picked in the same step", () => {
    expect(
      selectAdmission({ ready: ["a", "b", "c"], active: [], width: 3, conflicts: { a: ["b"] } }),
    ).toEqual(["a", "c"])
  })

  it("counts an active id once and never picks it again", () => {
    expect(
      selectAdmission({ ready: ["a", "b", "c"], active: ["a", "a"], width: 2, conflicts: {} }),
    ).toEqual(["b"])
  })

  it("admits nothing when every slot is taken", () => {
    expect(
      selectAdmission({ ready: ["a", "b"], active: ["x", "y"], width: 2, conflicts: {} }),
    ).toEqual([])
  })
})

describe("conflictSet", () => {
  it("mirrors the map's pairs, both directions, and drops no-overlap pairs", () => {
    const map = buildTouchMap({
      width: 4,
      items: [
        { id: "a", declared: ["src/shared.ts"] },
        { id: "b", declared: ["src/shared.ts"] },
        { id: "c", declared: ["src/disjoint.ts"] },
      ],
    })
    expect(conflictSet(map)).toEqual({ a: ["b"], b: ["a"] })
  })
})

describe("poolBatch fills to width", () => {
  it("claims every free slot, skipping only real conflicts", () => {
    const root = tmpRoot()
    const now = "2026-01-02T00:00:00.000Z"
    writeSlotPool(root, claimedState([], 3, now))
    const summary = {
      ...summaryOf([
        { id: "a", status: "planned" },
        { id: "b", status: "planned" },
        { id: "c", status: "planned" },
        { id: "d", status: "planned" },
      ]),
      zones: {
        a: ["src/shared.ts"],
        b: ["src/shared.ts"],
        c: ["src/c.ts"],
        d: ["src/d.ts"],
      },
    }

    const pooled = Autopilot.poolBatch({ root, summary, width: 3, now })
    // `b` shares a file with the earlier `a`: it is deferred, not the whole fill.
    expect(pooled.claimed).toEqual(["a", "c", "d"])
    expect(pooled.active).toEqual(["a", "c", "d"])
    expect(pooled.free).toBe(0)
  })

  it("treats a claim this step releases as free, so the slot is refilled now", () => {
    const root = tmpRoot()
    const now = "2026-01-02T00:00:00.000Z"
    writeSlotPool(root, claimedState(["a", "c"], 3, now))
    const summary = summaryOf([
      { id: "a", status: "merged" },
      { id: "b", status: "planned" },
      { id: "c", status: "in_progress" },
      { id: "d", status: "planned" },
    ])

    const pooled = Autopilot.poolBatch({ root, summary, width: 3, now })
    expect(pooled.released.map((release) => release.id)).toEqual(["a"])
    // The released slot plus the one free slot are both filled in this step.
    expect(pooled.claimed).toEqual(["b", "d"])
    expect(pooled.active).toEqual(["b", "c", "d"])
    expect(readSlotPool(root)?.claims.map((claim) => claim.id)).toEqual(["b", "c", "d"])
  })
})
