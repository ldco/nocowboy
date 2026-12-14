// `executable: false` — a registry/epic or a decision ticket owns no code.
//
// Measured failure this pins (PuppetMaster4, 2026-11-25): the 4.6.2 plan held
// an epic registry row and a decision ticket, both with verify directives, so a
// run treated them as work: a worker spent an hour "implementing" a document
// that had nothing to implement, and the reviewer spent another hour approving
// it. The roadmap now says which rows own code; the run must never provision a
// worktree for a row that does not.

import { describe, expect, it } from "bun:test"
import { frontier } from "@/nocowboy/roadmap/batch-selection"
import { roadmapSummaryFrom } from "@/nocowboy/session/autopilot/summary-parse"
import type { RoadmapSummary } from "@/nocowboy/session/autopilot/summary"

function summary(report: unknown): RoadmapSummary {
  return roadmapSummaryFrom({ features: report as unknown[] })
}

const CODE = { id: "ds-42", status: "planned", verify: ["pnpm run check"] }
const EPIC = { id: "r46-02-epic", status: "planned", executable: false, verify: ["pnpm run docs:check"] }
const DECISION = { id: "ds-48-decision", status: "planned", executable: false, verify: ["pnpm run docs:refs"] }

describe("executable: false marks a row that owns no code", () => {
  it("keeps such a row out of actionable and ready", () => {
    const s = summary([CODE, EPIC, DECISION])
    expect(s.actionable).toEqual(["ds-42"])
    expect(s.ready).toEqual(["ds-42"])
  })

  it("reports the skipped rows instead of hiding them", () => {
    const s = summary([CODE, EPIC, DECISION])
    expect(s.notExecutable).toEqual(["r46-02-epic", "ds-48-decision"])
    // They are not terminal: the plan still shows them as remaining work.
    expect(s.remaining).toContain("r46-02-epic")
  })

  it("treats a missing flag as executable (every older roadmap keeps working)", () => {
    const s = summary([{ id: "ds-39", status: "planned" }])
    expect(s.ready).toEqual(["ds-39"])
    expect(s.notExecutable).toBeUndefined()
  })

  it("never selects a non-executable row into a batch", () => {
    const s = summary([EPIC, CODE, DECISION])
    // Width 3 and three candidates: only the code row may be dispatched.
    expect(frontier(s).candidates).toEqual(["ds-42"])
  })

  it("does not fall back to a non-executable row when nothing else is startable", () => {
    const s = summary([EPIC, DECISION])
    const f = frontier(s)
    expect(f.candidates).toEqual([])
    expect(f.fallback).toEqual([])
  })

  it("keeps a dependent blocked by a non-executable prerequisite out of the frontier", () => {
    const s = summary([EPIC, { id: "dep", status: "planned", depends_on: ["r46-02-epic"] }])
    expect(frontier(s).candidates).toEqual([])
  })
})
