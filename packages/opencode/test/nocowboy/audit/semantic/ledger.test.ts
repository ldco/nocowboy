import { describe, expect, test } from "bun:test"
import {
  SemanticCoverageLedger,
  buildSemanticCoverage,
  coverageEntry,
  renderSemanticCoverage,
} from "../../../../src/nocowboy/audit/semantic/ledger"
import type { SemanticRunResult } from "../../../../src/nocowboy/audit/semantic/runner"
import { finding } from "../fixtures"

function result(overrides: Partial<SemanticRunResult> = {}): SemanticRunResult {
  return {
    subsystem: "src/core",
    language: "typescript",
    requirementIds: [],
    status: "clean",
    checked: true,
    reason: "",
    findings: [],
    rejected: [],
    elapsedMs: 0,
    slice: {
      subsystem: "src/core",
      language: "typescript",
      files: [],
      symbols: [],
      callEdges: [],
      importEdges: [],
      findings: [],
      stats: { symbols: 0, callEdges: 0, importEdges: 0, findings: 0, truncated: false },
    },
    ...overrides,
  }
}

describe("semantic coverage ledger", () => {
  test("maps a run to a coverage entry", () => {
    expect(coverageEntry(result())).toEqual({
      subsystem: "src/core",
      language: "typescript",
      status: "checked",
      reason: "",
      findings: 0,
      rejected: 0,
    })
  })

  test("aggregates checked and unchecked runs and their totals", () => {
    const coverage = buildSemanticCoverage([
      result({ findings: [finding()], rejected: [{ claim: {}, problems: ["repro is missing"] }] }),
      result({ subsystem: "legacy", language: "unknown", status: "unchecked", checked: false, reason: "unknown-language" }),
    ])
    expect(coverage.checked).toEqual(["src/core"])
    expect(coverage.unchecked).toEqual(["legacy"])
    expect(coverage.findings).toBe(1)
    expect(coverage.rejected).toBe(1)
  })

  test("the incremental ledger replaces a subsystem on retry without dropping others", () => {
    const ledger = new SemanticCoverageLedger()
    ledger.record(result({ status: "unchecked", checked: false, reason: "agent-error: timeout" }))
    ledger.record(result({ subsystem: "src/api", language: "python" }))
    ledger.record(result({ status: "clean", checked: true }))
    const coverage = ledger.coverage()
    expect(coverage.entries.map((entry) => entry.subsystem)).toEqual(["src/api", "src/core"])
    expect(coverage.checked).toEqual(["src/api", "src/core"])
    expect(coverage.unchecked).toEqual([])
  })

  test("renders explicit none sections", () => {
    const text = renderSemanticCoverage(buildSemanticCoverage([]))
    expect(text).toContain("0 subsystem(s) — 0 checked, 0 unchecked")
    expect(text).toContain("checked:\n  none")
    expect(text).toContain("unchecked:\n  none")
  })
})
