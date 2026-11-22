// ADR-031 D4: the plan's own verify lists are the reason a wave costs what it
// costs. The lint names the three list-level mistakes that made PM4's audit pay
// for the project gate ten times in one night. It warns; it never blocks.

import { describe, expect, it } from "bun:test"
import { formatVerifyLint, lintVerify } from "../../../src/nocowboy/roadmap/verify-lint"

describe("lintVerify", () => {
  it("flags a project-wide command declared as a stage proof", () => {
    const findings = lintVerify([{ id: "ds-20", verify: ["pnpm run check:all"] }])

    expect(findings.map((finding) => finding.rule)).toEqual(["release-in-stage"])
    expect(findings[0]?.message).toContain('"pnpm run check:all" is the project gate')
    expect(findings[0]?.message).toContain('"ds-20"')
  })

  it("does not flag a targeted test as the project gate", () => {
    const findings = lintVerify([{ id: "ds-20", verify: ["bun test test/a.test.ts"] }])

    expect(findings).toEqual([])
  })

  it("flags the same command declared twice on one feature", () => {
    const findings = lintVerify([
      { id: "ds-20", verify: ["bun test test/a.test.ts", "bun test test/a.test.ts"] },
    ])

    expect(findings.map((finding) => finding.rule)).toEqual(["duplicate-command"])
  })

  it("flags an item that declares only release proofs", () => {
    const findings = lintVerify([
      { id: "ds-24", verify: [{ type: "cmd", command: "pnpm run check:all", tier: "release" }] },
    ])

    expect(findings.map((finding) => finding.rule)).toEqual(["no-stage-proof"])
  })

  it("is silent on an honest plan", () => {
    const findings = lintVerify([
      {
        id: "ds-20",
        verify: [
          { type: "test", path: "packages/opencode/test/nocowboy/roadmap/verify.test.ts" },
          { type: "cmd", command: "pnpm run check:all", tier: "release" },
        ],
      },
    ])

    expect(findings).toEqual([])
  })

  it("names the plan when a row has no id", () => {
    const findings = lintVerify([{ verify: ["bun run test"] }])

    expect(findings[0]?.id).toBe("<plan>")
  })
})

describe("formatVerifyLint", () => {
  it("renders one warning line per finding, tagged with the rule", () => {
    const lines = formatVerifyLint(lintVerify([{ id: "ds-20", verify: ["bun run test"] }]))

    expect(lines).toHaveLength(1)
    expect(lines[0]).toStartWith("verify lint [release-in-stage] ")
  })
})
