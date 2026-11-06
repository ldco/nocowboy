import { describe, expect, it } from "bun:test"
import {
  isEpic,
  parseFailureBlocks,
  planRemediation,
  remediationExhausted,
  remediationRecord,
  remediationSteps,
} from "@/nocowboy/roadmap/remediation"

describe("remediation routing", () => {
  it("parses the verifier's failed directives under their FAIL line", () => {
    const output = [
      "  Theme shell [v1.0.0]",
      "    ✅ file ./src/theme.ts",
      "    ❌ grep ./src/shell.ts",
      "FAIL theme-shell",
      "",
      "  Budget [v1.0.0]",
      "    ❌ cmd pnpm run test:budgets",
      "FAIL budget, budget-2",
    ].join("\n")
    const parsed = parseFailureBlocks(output)
    expect(parsed.get("theme-shell")).toEqual([{ type: "grep", target: "./src/shell.ts", output: "❌ grep ./src/shell.ts" }])
    expect(parsed.get("budget")?.map((item) => item.target)).toEqual(["pnpm run test:budgets"])
    expect(parsed.get("budget-2")?.map((item) => item.type)).toEqual(["cmd"])
  })

  it("routes a code/test failure to worker -> reviewer", () => {
    const plan = planRemediation({ failed: [{ type: "cmd", target: "pnpm test" }], reason: "FAIL x" })
    expect(plan.agents).toEqual(["worker", "reviewer"])
  })

  it("routes a design failure through architect, and a large item through planner", () => {
    const design = planRemediation({
      failed: [
        { type: "file", target: "./docs/architecture/contract.md" },
        { type: "grep", target: "./src/contract.ts" },
      ],
    })
    expect(design.agents).toEqual(["architect", "worker", "reviewer"])

    const epic = planRemediation({
      feature: { title: "Legacy migration sweep", verify: [] },
      failed: [{ type: "cmd", target: "pnpm test" }],
    })
    expect(epic.agents).toEqual(["planner", "worker", "reviewer"])
    expect(epic.epic).toBe(true)
  })

  it("starts an unknown failure at the top of the ladder", () => {
    const plan = planRemediation({ failed: [], reason: "verifier died" })
    expect(plan.agents).toEqual(["architect", "planner", "worker", "reviewer"])
  })

  it("counts attempts and blocks after three", () => {
    const plan = planRemediation({ failed: [{ type: "cmd", target: "x" }] })
    const first = remediationRecord(plan, 0, "2026-11-06T00:00:00.000Z")
    expect(first.attempts).toBe(1)
    expect(remediationExhausted(first)).toBe(false)
    const third = remediationRecord(plan, 2, "2026-11-06T00:00:00.000Z")
    expect(third.attempts).toBe(3)
    expect(remediationExhausted(third)).toBe(true)
  })

  it("renders the plan as an ordered, evidence-bearing sequence", () => {
    const plan = planRemediation({
      feature: { title: "Platform rewrite", verify: [] },
      failed: [{ type: "cmd", target: "pnpm test" }],
    })
    const steps = remediationSteps(plan)
    expect(steps).toHaveLength(3)
    expect(steps[0]).toContain("planner")
    expect(steps[1]).toContain("worker")
    expect(steps[2]).toContain("reviewer")
    expect(steps[1]).toContain("pnpm test")
  })

  it("treats a many-proof feature as an epic", () => {
    expect(isEpic({ title: "small", verify: Array.from({ length: 10 }, () => ({})) })).toBe(true)
    expect(isEpic({ title: "small", verify: [{}] })).toBe(false)
  })
})
