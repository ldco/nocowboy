import { describe, expect, it } from "bun:test"
import {
  classifyFailure,
  isEpic,
  parseFailureBlocks,
  planRemediation,
  remediationExhausted,
  remediationRecord,
  remediationSteps,
} from "@/nocowboy/roadmap/remediation"

describe("failure classification", () => {
  it("classifies from the directive and its evidence, not just its type", () => {
    expect(classifyFailure({ type: "file", target: "docs/architecture/contract.md" })).toBe("missing-doc")
    expect(classifyFailure({ type: "file", target: "docs/specs/item.md" })).toBe("spec")
    expect(classifyFailure({ type: "cmd", target: "bun run typecheck", detail: "error TS2307: Cannot find module" })).toBe("type-error")
    expect(classifyFailure({ type: "cmd", target: "bun test", detail: "AssertionError: expected 1 to be 2" })).toBe("test-failure")
    expect(classifyFailure({ type: "cmd", target: "pnpm build", detail: "vite build failed: bundle budget exceeded" })).toBe("build-failure")
    expect(classifyFailure({ type: "grep", target: "./src/x.ts" })).toBe("grep-mismatch")
    expect(classifyFailure({ type: "file", target: "src/x.ts", detail: "ENOENT: no such file" })).toBe("missing-module")
    expect(classifyFailure({ type: "file", target: "src/x.ts" })).toBe("unknown")
  })
})

describe("remediation routing", () => {
  const testFailure = { type: "cmd" as const, target: "pnpm test", detail: "1 failing test: AssertionError" }

  it("parses directives and the evidence lines under them", () => {
    const output = [
      "  Theme shell [v1.0.0]",
      "    ❌ cmd pnpm test",
      "       AssertionError: expected 1 to be 2",
      "       1 failing",
      "FAIL theme-shell",
      "",
      "  Spec [v1.0.0]",
      "    ❌ file ./docs/specs/item.md",
      "FAIL spec-item",
    ].join("\n")
    const parsed = parseFailureBlocks(output)
    expect(parsed.get("theme-shell")?.[0]).toMatchObject({ type: "cmd", target: "pnpm test" })
    expect(parsed.get("theme-shell")?.[0].detail).toContain("AssertionError")
    expect(parsed.get("spec-item")?.[0]).toMatchObject({ type: "file", target: "./docs/specs/item.md" })
  })

  it("routes a proven test failure to worker -> reviewer", () => {
    const plan = planRemediation({ failed: [testFailure], reason: "FAIL x" })
    expect(plan.agents).toEqual(["worker", "reviewer"])
    expect(plan.why).toContain("test-failure")
  })

  it("routes a docs-only or spec-only failure to the matching mind", () => {
    expect(planRemediation({ failed: [{ type: "file", target: "docs/adr/0001.md" }] }).agents).toEqual(["architect", "reviewer"])
    expect(planRemediation({ failed: [{ type: "file", target: "docs/specs/item.md" }] }).agents).toEqual(["planner", "reviewer"])
  })

  it("fails OPEN to the full ladder on mixed or unknown evidence", () => {
    const mixed = planRemediation({
      failed: [{ type: "file", target: "docs/adr/0001.md" }, { type: "cmd", target: "pnpm test" }],
    })
    expect(mixed.agents).toEqual(["architect", "planner", "worker", "reviewer"])
    expect(planRemediation({ failed: [], reason: "verifier died" }).agents).toEqual([
      "architect",
      "planner",
      "worker",
      "reviewer",
    ])
  })

  it("gives a dependency hub a plan before code", () => {
    const plan = planRemediation({ feature: { title: "small", verify: [] }, failed: [testFailure], dependents: 4 })
    expect(plan.epic).toBe(true)
    expect(plan.agents).toEqual(["planner", "worker", "reviewer"])
  })

  it("counts attempts and blocks after three", () => {
    const plan = planRemediation({ failed: [testFailure] })
    expect(remediationRecord(plan, 0, "2026-11-06T00:00:00.000Z").attempts).toBe(1)
    expect(remediationExhausted(remediationRecord(plan, 1))).toBe(false)
    expect(remediationExhausted(remediationRecord(plan, 2))).toBe(true)
  })

  it("renders the plan as an ordered sequence with classified evidence", () => {
    const plan = planRemediation({ feature: { title: "Platform rewrite", verify: [] }, failed: [testFailure] })
    const steps = remediationSteps(plan)
    expect(steps).toHaveLength(3)
    expect(steps[0]).toContain("planner")
    expect(steps[1]).toContain("worker")
    expect(steps[2]).toContain("reviewer")
    expect(steps[1]).toContain("test-failure")
  })

  it("treats many proofs as an epic", () => {
    expect(isEpic({ title: "small", verify: Array.from({ length: 10 }, () => ({})) })).toBe(true)
    expect(isEpic({ title: "small", verify: [{}] })).toBe(false)
  })
})
