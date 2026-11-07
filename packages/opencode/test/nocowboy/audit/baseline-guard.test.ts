import { describe, expect, test } from "bun:test"
import { createBaseline } from "../../../src/nocowboy/audit/baseline"
import { detectAbsentPrunes, renderGuardViolations } from "../../../src/nocowboy/audit/baseline-guard"
import { finding } from "./fixtures"

describe("audit baseline guard", () => {
  const visible = finding({ ruleId: "graph/dead-exports", path: "src/visible.ts", symbol: "visible" })
  const invisible = finding({
    ruleId: "graph/dead-exports",
    path: "packaging/mcp-servers/git/src/prompts.ts",
    symbol: "prompts",
  })

  test("flags an entry removed while its file is absent here but present in the trunk", () => {
    const previous = createBaseline([visible, invisible])
    const next = createBaseline([visible])
    const violations = detectAbsentPrunes({
      previous,
      next,
      presentInTree: (path) => path === visible.path,
      presentInTrunk: () => true,
    })

    expect(violations).toHaveLength(1)
    expect(violations[0].id).toBe(invisible.id)
    expect(violations[0].path).toBe(invisible.path)
    expect(renderGuardViolations("scripts/audit-baseline.json", violations)).toContain(invisible.id)
  })

  test("allows a removal when the file is gone from the trunk too", () => {
    const violations = detectAbsentPrunes({
      previous: createBaseline([invisible]),
      next: createBaseline([]),
      presentInTree: () => false,
      presentInTrunk: () => false,
    })
    expect(violations).toEqual([])
  })

  test("allows a removal when the file is still visible in this tree", () => {
    const violations = detectAbsentPrunes({
      previous: createBaseline([visible]),
      next: createBaseline([]),
      presentInTree: () => true,
      presentInTrunk: () => true,
    })
    expect(violations).toEqual([])
  })

  test("ignores an entry that is still in the incoming baseline", () => {
    const violations = detectAbsentPrunes({
      previous: createBaseline([invisible]),
      next: createBaseline([invisible]),
      presentInTree: () => false,
      presentInTrunk: () => true,
    })
    expect(violations).toEqual([])
  })
})
