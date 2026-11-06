import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  AUDIT_BASELINE_PATH,
  AUDIT_BASELINE_VERSION,
  AuditBaselineError,
  compareFindings,
  createBaseline,
  loadBaseline,
  parseBaseline,
  writeBaseline,
} from "@/nocowboy/audit/baseline"
import { finding } from "../fixtures"

describe("audit baseline", () => {
  test("records findings by stable id, deduplicated and sorted", () => {
    const one = finding({ ruleId: "graph/dead-exports", path: "src/a.ts", symbol: "a" })
    const two = finding({ ruleId: "graph/dead-exports", path: "src/b.ts", symbol: "b" })
    const baseline = createBaseline([two, one, one])

    expect(baseline.version).toBe(AUDIT_BASELINE_VERSION)
    expect(baseline.findings).toHaveLength(2)
    expect(baseline.findings.map((entry) => entry.id)).toEqual([...baseline.findings.map((entry) => entry.id)].sort())
    expect(baseline.findings.every((entry) => entry.id.startsWith("af_"))).toBe(true)
  })

  test("a re-run with the same findings has 0 new and 0 fixed", () => {
    const findings = [
      finding({ ruleId: "graph/import-cycles", path: "src/a.ts", symbol: "a|b" }),
      finding({ ruleId: "graph/dead-exports", path: "src/b.ts", symbol: "b" }),
    ]
    const comparison = compareFindings(findings, createBaseline(findings))
    expect(comparison.ok).toBe(true)
    expect(comparison.newFindings).toEqual([])
    expect(comparison.legacyFindings).toHaveLength(2)
    expect(comparison.fixed).toEqual([])
  })

  test("reports only a genuinely new finding and lists fixed baseline entries", () => {
    const legacy = finding({ ruleId: "graph/dead-exports", path: "src/a.ts", symbol: "a" })
    const fresh = finding({ ruleId: "graph/dead-exports", path: "src/b.ts", symbol: "b" })
    const comparison = compareFindings([fresh], createBaseline([legacy]))

    expect(comparison.ok).toBe(false)
    expect(comparison.newFindings.map((entry) => entry.id)).toEqual([fresh.id])
    expect(comparison.fixed).toEqual([legacy.id])
  })

  test("loads and writes a baseline round-trip; a missing file is empty", () => {
    const dir = mkdtempSync(join(tmpdir(), "audit-baseline-"))
    const path = join(dir, AUDIT_BASELINE_PATH)
    expect(loadBaseline(path)).toEqual({ version: AUDIT_BASELINE_VERSION, findings: [] })

    const recorded = finding({ ruleId: "graph/layer-violations", path: "src/ui/a.ts", symbol: "src/data/b.ts" })
    const written = writeBaseline(path, [recorded])
    expect(loadBaseline(path)).toEqual(written)
    expect(written.findings).toHaveLength(1)
  })

  test("rejects a malformed baseline instead of silently accepting everything", () => {
    expect(() => parseBaseline("not json")).toThrow(AuditBaselineError)
    expect(() => parseBaseline(JSON.stringify({ version: 99, findings: [] }))).toThrow("version must be")
    expect(() => parseBaseline(JSON.stringify({ version: AUDIT_BASELINE_VERSION, findings: "nope" }))).toThrow(
      'requires a "findings" array',
    )
    expect(() =>
      parseBaseline(JSON.stringify({ version: AUDIT_BASELINE_VERSION, findings: [{ id: "bad", ruleId: "x", path: "y" }] })),
    ).toThrow("invalid audit baseline entry")
  })
})
