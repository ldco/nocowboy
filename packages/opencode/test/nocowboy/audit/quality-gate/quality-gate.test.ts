import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runQualityGate } from "../../../../src/cli/cmd/audit"
import {
  DEFAULT_QUALITY_TARGETS,
  evaluateQualityGate,
  parseQualityTargets,
  renderQualityGate,
  toQualityGateJson,
} from "../../../../src/nocowboy/audit/quality-gate"
import { runSemanticCorpus } from "../../../../src/nocowboy/audit/semantic/corpus"
import { SEMANTIC_DOMAINS } from "../../../../src/nocowboy/audit/semantic/corpus/corpus"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function project(): string {
  const root = mkdtempSync(join(tmpdir(), "quality-gate-"))
  roots.push(root)
  return root
}

describe("release quality gate", () => {
  test("measures precision/recall/FPSR per domain and StackPack and passes the floors", async () => {
    const report = await runSemanticCorpus()
    const gate = evaluateQualityGate(report)
    expect(gate.targets).toEqual(DEFAULT_QUALITY_TARGETS)
    expect(gate.domains.map((scope) => scope.target).sort()).toEqual([...SEMANTIC_DOMAINS].sort())
    expect(gate.stacks.length).toBeGreaterThan(0)
    expect(gate.stacks.some((scope) => scope.target === "express")).toBe(true)
    for (const scope of [...gate.domains, ...gate.stacks]) {
      expect(scope.cases).toBeGreaterThan(0)
      expect(scope.precision === null || (scope.precision >= 0 && scope.precision <= 1)).toBe(true)
      expect(scope.recall === null || (scope.recall >= 0 && scope.recall <= 1)).toBe(true)
      expect(scope.fpsr === null || (scope.fpsr >= 0 && scope.fpsr <= 1)).toBe(true)
    }
    expect(gate.ok).toBe(true)
    expect(gate.problems).toEqual([])
  })

  test("a scope below target blocks the release and is named", async () => {
    const report = await runSemanticCorpus()
    const gate = evaluateQualityGate(report, { precision: 1, recall: 1, fpsr: 0 })
    expect(gate.ok).toBe(false)
    expect(gate.problems.length).toBeGreaterThan(0)
    expect(gate.problems.join("\n")).toContain("precision")
    const text = renderQualityGate(gate)
    expect(text).toContain("FAIL")
    expect(text).toContain("release blocked:")
    expect(text).toContain("domains:")
    expect(text).toContain("stacks:")
    const json = toQualityGateJson(gate) as { ok: boolean; domains: unknown[]; stacks: unknown[] }
    expect(json.ok).toBe(false)
    expect(json.domains.length).toBe(gate.domains.length)
    expect(json.stacks.length).toBe(gate.stacks.length)
  })

  test("the CLI gates on the target file and updates the trend", async () => {
    const root = project()
    const out: string[] = []
    const io = { out: (text: string) => out.push(text), err: (text: string) => out.push(text) }
    expect(await runQualityGate({ root }, io)).toBe(0)
    expect(out.join("\n")).toContain("audit quality gate: PASS")
    expect(out.join("\n")).toContain("stacks:")

    mkdirSync(join(root, ".nocowboy"), { recursive: true })
    writeFileSync(join(root, ".nocowboy", "audit-quality.json"), JSON.stringify({ precision: 1, fpsr: 0 }))
    const strict: string[] = []
    expect(
      await runQualityGate({ root }, { out: (text) => strict.push(text), err: (text) => strict.push(text) }),
    ).toBe(1)
    expect(strict.join("\n")).toContain("release blocked")
  })

  test("threshold overrides are strict: a bad file cannot silently loosen the gate", () => {
    const parsed = parseQualityTargets({ precision: 0.9, recall: 0.7, fpsr: 0.1 })
    expect(parsed).toEqual({ precision: 0.9, recall: 0.7, fpsr: 0.1 })
    expect(() => parseQualityTargets({ precision: 1.5 })).toThrow("between 0 and 1")
    expect(() => parseQualityTargets({ fpsr: -0.1 })).toThrow("between 0 and 1")
    expect(() => parseQualityTargets({ recall: "high" })).toThrow("must be a number")
    expect(() => parseQualityTargets([])).toThrow("must be an object")
    // A typo must not silently fall back to the default floor.
    expect(() => parseQualityTargets({ precison: 0.9 })).toThrow("unknown field: precison")
    expect(() => parseQualityTargets({ precision: 0.9, fpssr: 0.1 })).toThrow("unknown field: fpssr")
  })
})
