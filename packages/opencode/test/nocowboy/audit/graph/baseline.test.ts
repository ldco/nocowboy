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
  mergeBaseline,
  parseBaseline,
  pruneBaseline,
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

  test("info/hypothesis coverage findings are reported but never baselined", () => {
    const coverage = finding({
      ruleId: "graph/self-reexport",
      path: "src/bus/index.ts",
      symbol: "Bus",
      severity: "info",
      confidence: "hypothesis",
    })
    const defect = finding({ ruleId: "graph/dead-exports", path: "src/a.ts", symbol: "a" })

    const baseline = createBaseline([coverage, defect])
    expect(baseline.findings.map((entry) => entry.id)).toEqual([defect.id])

    const comparison = compareFindings([coverage, defect], baseline)
    expect(comparison.newFindings).toEqual([])
    expect(comparison.legacyFindings.map((entry) => entry.id)).toEqual([defect.id])
    expect(comparison.fixed).toEqual([])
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

  test("separates a genuine fix from an entry whose file is absent from the tree", () => {
    const present = finding({ ruleId: "graph/dead-exports", path: "src/present.ts", symbol: "present" })
    const absent = finding({ ruleId: "graph/dead-exports", path: "packaging/mcp-servers/git/src/prompts.ts", symbol: "p" })
    const comparison = compareFindings([], createBaseline([present, absent]), {
      present: (path) => path === present.path,
    })

    expect(comparison.fixed).toEqual([present.id])
    expect(comparison.unseen).toEqual([absent.id])
    expect(comparison.newFindings).toEqual([])
    expect(comparison.ok).toBe(true)
  })

  test("union merge adds findings and keeps every existing entry", () => {
    const kept = finding({ ruleId: "graph/dead-exports", path: "packaging/mcp-servers/git/src/prompts.ts", symbol: "p" })
    const replaced = finding({ ruleId: "graph/dead-exports", path: "src/a.ts", symbol: "a" })
    const fresh = finding({ ruleId: "graph/dead-exports", path: "src/b.ts", symbol: "b" })
    const merged = mergeBaseline([replaced, fresh], createBaseline([kept, replaced]))

    expect(merged.added.map((entry) => entry.id)).toEqual([fresh.id])
    expect(merged.preserved.map((entry) => entry.id)).toEqual([kept.id])
    expect(merged.baseline.findings.map((entry) => entry.id).sort()).toEqual([kept.id, replaced.id, fresh.id].sort())
  })

  test("prune removes explicitly named ids only", () => {
    const keep = finding({ ruleId: "graph/dead-exports", path: "src/keep.ts", symbol: "keep" })
    const drop = finding({ ruleId: "graph/dead-exports", path: "src/drop.ts", symbol: "drop" })
    const result = pruneBaseline(createBaseline([keep, drop]), { ids: [drop.id], currentIds: new Set([keep.id]) })

    expect(result.removed.map((entry) => entry.id)).toEqual([drop.id])
    expect(result.baseline.findings.map((entry) => entry.id)).toEqual([keep.id])
  })

  test("prune refuses a live id and a missing id", () => {
    const live = finding({ ruleId: "graph/dead-exports", path: "src/live.ts", symbol: "live" })
    const baseline = createBaseline([live])
    expect(() => pruneBaseline(baseline, { ids: [live.id], currentIds: new Set([live.id]) })).toThrow(/still reports/)
    expect(() => pruneBaseline(baseline, { ids: ["af_00000000000000000000000000000000"] })).toThrow(/not in the baseline/)
  })

  test("prune without ids needs current findings", () => {
    const one = finding({ ruleId: "graph/dead-exports", path: "src/a.ts", symbol: "a" })
    expect(() => pruneBaseline(createBaseline([one]))).toThrow(/requires current findings/)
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
