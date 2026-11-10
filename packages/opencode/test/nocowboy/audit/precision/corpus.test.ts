import { describe, expect, test } from "bun:test"
import { coreRegistry } from "../../../../src/nocowboy/audit/registry"
import {
  BLOCKING_RULE_POLICY,
  CLEAN_CORPUS,
  assertBlockingCoverage,
  buildPrecisionReport,
  scanCleanCorpus,
  scanCorpus,
} from "../../../../src/nocowboy/audit/precision"
import type { CorpusCase } from "../../../../src/nocowboy/audit/precision"
import { parseCorpus } from "../../../../src/nocowboy/audit/precision/corpus"
import { BOUNDARY_RULE_ID } from "../../../../src/nocowboy/audit/rules/boundary"
import { CONTRACT_RULE_IDS } from "../../../../src/nocowboy/audit/rules/contract"
import { packRuleId } from "../../../../src/nocowboy/audit/languages/types"

function cleanCase(id: string): CorpusCase {
  const entry = CLEAN_CORPUS.find((candidate) => candidate.id === id)
  if (!entry) throw new Error(`missing corpus case ${id}`)
  return entry
}

describe("clean corpus stays clean", () => {
  test("every clean case yields no finding from the shipping adapters", async () => {
    const scan = await scanCleanCorpus()
    const byId = new Map(scan.cases.map((entry) => [entry.id, entry]))
    const dirty = scan.findings
      .filter((entry) => byId.get(entry.caseId)?.verdict === "clean")
      .map((entry) => `${entry.caseId} ${entry.finding.language}/${entry.finding.ruleId} ${entry.finding.path}:${entry.finding.line}`)
    expect(dirty).toEqual([])
  })

  test("the corpus covers the stacks and FP classes named by the 1.23.0 review", () => {
    const ids = new Set(CLEAN_CORPUS.map((entry) => entry.id))
    for (const id of [
      // Python annotation classes.
      "py-fastapi-typed-containers",
      "py-fastapi-pep604",
      "py-fastapi-annotated",
      "py-fastapi-multiline",
      // .js specifier on TypeScript, generic Tool.define, inline permission.
      "ts-js-specifier",
      "ts-tool-generic-boundary",
      "ts-tool-generic-contract",
      // api receiver and Nest.
      "ts-api-receiver",
      "ts-nest-controller",
      // the harness's own Effect HttpApi idiom.
      "harness-effect-httpapi",
      // reference stacks.
      "ts-pack-clean",
      "py-pack-clean",
      "go-pack-clean",
      "rust-axum-clean",
    ]) {
      expect(ids.has(id)).toBe(true)
    }
  })

  test("the NodeNext .js specifier resolves to its .ts source (regression)", async () => {
    const scan = await scanCleanCorpus()
    const findings = scan.findings.filter((entry) => entry.caseId === "ts-js-specifier")
    expect(findings).toEqual([])
  })

  test("a .js specifier that points at nothing is still a finding", async () => {
    const drift: CorpusCase = {
      id: "synthetic-js-specifier-drift",
      kind: "contract",
      language: "typescript",
      verdict: "defect",
      expectedRules: ["contract/command-registry"],
      note: "regression guard: stripping .js must not turn a missing module into a pass",
      files: [
        {
          path: "src/commands.ts",
          source: 'import { MissingCommand } from "./cli/cmd/missing.js"\n\nexport const commands = [MissingCommand]\n',
        },
      ],
    }
    // The corpus scanner is pure over its input; scan the synthetic case alone.
    const scan = await scanCorpus([drift])
    expect(scan.findings.map((entry) => entry.finding.ruleId)).toEqual(["contract/command-registry"])
  })
})

describe("blocking rules have clean-corpus evidence", () => {
  test("the shipped registry and corpus pass the registration gate", async () => {
    const scan = await scanCleanCorpus()
    expect(() => assertBlockingCoverage(coreRegistry(), scan)).not.toThrow()
  })

  test("every policy rule is registered as blocking with the declared cases", () => {
    const registry = coreRegistry()
    for (const rule of registry.rules().filter((entry) => entry.blocking)) {
      expect(rule.cleanCorpus?.length ?? 0).toBeGreaterThan(0)
      for (const id of rule.cleanCorpus ?? []) {
        expect(cleanCase(id).verdict).toBe("clean")
      }
    }
  })

  test("the precision report is green on the shipped corpus", async () => {
    const report = buildPrecisionReport(await scanCleanCorpus())
    expect(report.ok).toBe(true)
    expect(report.false).toBe(0)
    // 15 boundary/pack/contract cases + 7 code-quality defect cases + 5 shell cases.
    expect(report.defectCases).toBe(27)
    for (const rule of report.rules.filter((entry) => entry.blocking)) {
      expect(rule.false).toBe(0)
    }
  })

  test("every blocking rule is exercised by a defect case (adversarial evidence)", () => {
    for (const spec of BLOCKING_RULE_POLICY) {
      const exercised = CLEAN_CORPUS.some(
        (entry) => entry.verdict === "defect" && (entry.expectedRules ?? []).includes(spec.ruleId),
      )
      expect({ rule: spec.ruleId, exercised }).toEqual({ rule: spec.ruleId, exercised: true })
    }
  })

  test("the defect expectations name the constants the adapters emit", () => {
    const expected = new Set(CLEAN_CORPUS.flatMap((entry) => entry.expectedRules ?? []))
    for (const ruleId of [
      BOUNDARY_RULE_ID,
      CONTRACT_RULE_IDS.toolPermission,
      CONTRACT_RULE_IDS.commandRegistry,
      CONTRACT_RULE_IDS.pythonRouteWithoutSchema,
      CONTRACT_RULE_IDS.goHandlerNotRegistered,
      packRuleId("python", "py-pickle-load"),
      packRuleId("typescript", "ts-hardcoded-secret"),
      packRuleId("go", "go-ignored-error"),
    ]) {
      expect(expected.has(ruleId)).toBe(true)
    }
  })
})

describe("corpus data is validated at load time", () => {
  const base = {
    id: "case",
    kind: "pack",
    language: "typescript",
    verdict: "clean",
    files: [{ path: "src/a.ts", source: "const a = 1\n" }],
    note: "note",
  }

  test("rejects a missing cases array and duplicate ids", () => {
    expect(() => parseCorpus({})).toThrow('"cases" array')
    expect(() => parseCorpus({ cases: [base, base] })).toThrow("duplicate corpus case id")
  })

  test("rejects a defect case without expected rules", () => {
    expect(() => parseCorpus({ cases: [{ ...base, verdict: "defect" }] })).toThrow("requires expectedRules")
  })

  test("rejects an unknown kind or verdict", () => {
    expect(() => parseCorpus({ cases: [{ ...base, kind: "magic" }] })).toThrow("kind is invalid")
    expect(() => parseCorpus({ cases: [{ ...base, verdict: "maybe" }] })).toThrow("verdict is invalid")
  })
})
