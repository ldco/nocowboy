import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { formatRoadmapHealth, readRoadmapHealth, validateRoadmap } from "@/nocowboy/roadmap/health"
import { validateRoadmap as validateWithScript } from "../../../../scripts/lib/roadmap-types"

const versions = [{ tag: "v1.0.0", date: "2026-01-01", description: "one" }]
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function project(active: unknown[], finished?: unknown[]): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-health-"))
  roots.push(root)
  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(path.join(root, "docs", "roadmap.json"), JSON.stringify({ versions, features: active }))
  if (finished) writeFileSync(path.join(root, "docs", "roadmap-finished.json"), JSON.stringify({ versions, features: finished }))
  return root
}

function roadmap(features: unknown[], extra: Record<string, unknown> = {}): unknown {
  return { versions, features, ...extra }
}

describe("roadmap health", () => {
  it("accepts a clean roadmap", () => {
    const health = validateRoadmap(
      roadmap([
        { id: "a", title: "A", status: "done", review: { started_at: "x", audit: { ok: true, at: "x" } } },
        { id: "b", title: "B", status: "planned", depends_on: ["a"] },
      ]),
    )
    expect(health.ok).toBe(true)
    expect(health.errors).toEqual([])
    expect(health.counts).toMatchObject({ done: 1, planned: 1 })
    expect(formatRoadmapHealth(health)).toContain("Roadmap health: ok")
  })

  it("reports duplicate and colliding ids", () => {
    const health = validateRoadmap(
      roadmap([
        { id: "ds-11", title: "A", status: "planned" },
        { id: "ds-11", title: "B", status: "planned" },
        { id: "DS-11", title: "C", status: "planned" },
      ]),
    )
    expect(health.ok).toBe(false)
    expect(health.errors.map((issue) => issue.code)).toContain("duplicate-id")
    expect(health.errors.map((issue) => issue.code)).toContain("id-collision")
  })

  it("reports unknown statuses, unknown dependencies and self-dependencies", () => {
    const health = validateRoadmap(
      roadmap([
        { id: "a", title: "A", status: "in-flight" },
        { id: "b", title: "B", status: "planned", depends_on: ["missing", "b"] },
      ]),
    )
    const codes = health.errors.map((issue) => issue.code)
    expect(codes).toContain("unknown-status")
    expect(codes).toContain("unknown-dependency")
    expect(codes).toContain("self-dependency")
    expect(health.ok).toBe(false)
  })

  it("detects dependency cycles", () => {
    const health = validateRoadmap(
      roadmap([
        { id: "a", title: "A", status: "planned", depends_on: ["b"] },
        { id: "b", title: "B", status: "planned", depends_on: ["c"] },
        { id: "c", title: "C", status: "planned", depends_on: ["a"] },
      ]),
    )
    expect(health.ok).toBe(false)
    const cycle = health.errors.find((issue) => issue.code === "dependency-cycle")
    expect(cycle?.detail).toContain("a ->")
    expect(cycle?.detail).toContain("-> a")
  })

  it("blocks a dependency that can never become done", () => {
    const health = validateRoadmap(
      roadmap([
        { id: "a", title: "A", status: "abandoned" },
        { id: "b", title: "B", status: "planned", depends_on: ["a"] },
      ]),
    )
    expect(health.ok).toBe(false)
    expect(health.errors.map((issue) => issue.code)).toContain("dead-dependency")
  })

  it("reports malformed verify directives", () => {
    const health = validateRoadmap(
      roadmap([
        { id: "a", title: "A", status: "planned", verify: [{ type: "grep", path: "src/a.ts" }] },
        { id: "b", title: "B", status: "planned", verify: [{ type: "nonsense" }] },
      ]),
    )
    const codes = health.errors.map((issue) => issue.code)
    expect(codes).toContain("verify-missing-pattern")
    expect(codes).toContain("unknown-verify-type")
  })

  it("warns about legacy review trails without blocking", () => {
    const health = validateRoadmap(
      roadmap([
        { id: "a", title: "A", status: "merged", review: { started_at: "x" } },
        { id: "b", title: "B", status: "done" },
      ]),
    )
    expect(health.ok).toBe(true)
    expect(health.warnings.map((issue) => issue.code)).toContain("merge-proof-missing")
    expect(health.warnings.map((issue) => issue.code)).toContain("done-without-audit")
  })

  it("treats an unreadable document as a blocking error", () => {
    const health = validateRoadmap("{ not json")
    expect(health.ok).toBe(false)
    expect(health.errors[0]?.code).toBe("roadmap-not-object")
  })

  it("validates the active plan, not the finished archive", () => {
    const root = project(
      [{ id: "a", title: "A", status: "planned" }],
      // Historical rows: no audit, a broken directive. None of it can make the
      // conductor work the wrong active item.
      [{ id: "old", title: "Old", status: "done", verify: [{ type: "nonsense" }] }],
    )
    const health = readRoadmapHealth(root)
    expect(health.ok).toBe(true)
    expect(health.total).toBe(1)
    expect(health.counts).toEqual({ planned: 1 })
    expect(health.errors).toEqual([])
    expect(health.warnings).toEqual([])
  })

  it("blocks the active plan and resolves dependencies against the archive", () => {
    const root = project(
      [
        { id: "old", title: "old", status: "planned", depends_on: ["archived"] },
        { id: "bad", title: "bad", status: "nonsense" },
      ],
      [{ id: "archived", title: "Archived", status: "done" }],
    )
    const health = readRoadmapHealth(root)
    expect(health.ok).toBe(false)
    // The dependency on an archived done feature is valid.
    expect(health.errors.map((issue) => issue.code)).toEqual(["unknown-status"])
  })

  it("agrees with the canonical project validator on the shared rules", () => {
    const valid = roadmap([
      { id: "a", title: "A", status: "done", review: { started_at: "x", audit: { ok: true, at: "x" } } },
      { id: "b", title: "B", status: "planned", depends_on: ["a"] },
    ]) as never
    expect(validateWithScript(valid)).toEqual([])
    expect(validateRoadmap(valid).errors).toEqual([])

    const broken = roadmap([
      { id: "a", title: "A", status: "planned", depends_on: ["a"] },
      { id: "a", title: "B", status: "bogus" },
    ]) as never
    expect(validateWithScript(broken).length).toBeGreaterThan(0)
    expect(validateRoadmap(broken).errors.length).toBeGreaterThan(0)
  })
})
