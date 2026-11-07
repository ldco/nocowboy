import { describe, expect, test } from "bun:test"
import { createFinding, type AuditFinding } from "../../../../src/nocowboy/audit/finding"
import { evaluateRatchet } from "../../../../src/nocowboy/audit/ratchet"
import type { AuditBaseline } from "../../../../src/nocowboy/audit/baseline"
import {
  buildPrecisionReport,
  containFindings,
  createRatchetGate,
  renderPrecisionText,
  scanCleanCorpus,
  toPrecisionJson,
  type CorpusScan,
} from "../../../../src/nocowboy/audit/precision"

const EMPTY_BASELINE: AuditBaseline = { version: 1, findings: [] }

function ruleFinding(ruleId: string, overrides: Partial<Parameters<typeof createFinding>[0]> = {}): AuditFinding {
  return createFinding({
    language: "typescript",
    ruleId,
    ruleVersion: "1.0.0",
    severity: "critical",
    confidence: "confirmed",
    detector: "deterministic",
    path: "packages/opencode/src/example.ts",
    line: 7,
    evidence: [`${ruleId} at packages/opencode/src/example.ts:7`],
    repro: "bun scripts/quality-ratchet.ts",
    message: `${ruleId} message`,
    symbol: "Example.run",
    ...overrides,
  })
}

/** Inject one extra finding into a real clean case to simulate a regression. */
function withInjectedFalsePositive(scan: CorpusScan, ruleId: string): CorpusScan {
  return {
    ...scan,
    findings: [
      ...scan.findings,
      {
        caseId: "ts-pack-clean",
        finding: ruleFinding(ruleId, { language: "typescript" }),
      },
    ],
  }
}

describe("precision report", () => {
  test("prints one row per rule with hits, confirmed and false", async () => {
    const report = buildPrecisionReport(await scanCleanCorpus())
    const text = renderPrecisionText(report)
    expect(text).toContain("rule")
    expect(text).toContain("hits")
    expect(text).toContain("confirmed")
    expect(text).toContain("false")
    expect(text).toContain("typescript/boundary/unvalidated-input")
    expect(text).toContain("result: OK (no false positives)")
    expect(text).toContain(`precision corpus: ${report.cases} case(s)`)

    const json = toPrecisionJson(report)
    expect(json.ok).toBe(true)
    expect(json.false).toBe(0)
    expect(Array.isArray(json.rules)).toBe(true)
    const row = (json.rules as Array<Record<string, unknown>>).find(
      (entry) => entry.ruleId === "language/typescript/ts-hardcoded-secret",
    )
    expect(row).toMatchObject({ hits: 1, confirmed: 1, false: 0, blocking: true })
  })

  test("a known false positive turns the report red and downgrades the rule", async () => {
    const scan = await scanCleanCorpus()
    const dirty = withInjectedFalsePositive(scan, "language/typescript/ts-dynamic-eval")
    const report = buildPrecisionReport(dirty)

    expect(report.ok).toBe(false)
    expect(report.false).toBe(1)
    const rule = report.rules.find((entry) => entry.ruleId === "language/typescript/ts-dynamic-eval")!
    expect(rule.false).toBe(1)
    // One confirmed hit on the adversarial case plus the injected false hit.
    expect(rule.hits).toBe(2)
    expect(rule.fpRate).toBe(0.5)
    expect(rule.blocking).toBe(false)
    expect(rule.downgraded).toBe(true)
    expect(rule.posture).toBe("hypothesis")
    expect(report.downgraded).toContain("typescript/language/typescript/ts-dynamic-eval")
    expect(renderPrecisionText(report)).toContain("result: FAIL (1 false positive(s))")
  })

  test("a declared blocking rule that never fires is still listed as blocking", async () => {
    const scan = await scanCleanCorpus()
    const report = buildPrecisionReport(scan, {
      policy: [{ language: "typescript", ruleId: "example/never-fires", cleanCorpus: ["ts-pack-clean"], fpBudget: 0 }],
    })
    const rule = report.rules.find((entry) => entry.ruleId === "example/never-fires")!
    expect(rule.hits).toBe(0)
    expect(rule.confirmed).toBe(0)
    expect(rule.false).toBe(0)
    expect(rule.posture).toBe("blocking")
    expect(rule.blocking).toBe(true)
  })
})

describe("false-positive containment at the merge gate", () => {
  test("a contained finding is reported as a hypothesis, not a blocker", async () => {
    const scan = await scanCleanCorpus()
    const dirty = withInjectedFalsePositive(scan, "language/typescript/ts-dynamic-eval")
    const report = buildPrecisionReport(dirty)
    const finding = ruleFinding("language/typescript/ts-dynamic-eval")

    const [contained] = containFindings([finding], report)
    expect(contained!.confidence).toBe("hypothesis")
    expect(contained!.id).toBe(finding.id)

    const ratchet = evaluateRatchet([finding], EMPTY_BASELINE, { blocks: createRatchetGate(report) })
    expect(ratchet.blockers).toEqual([])
    // The gate demotes a confirmed finding of a contained rule without hiding
    // it: it stays visible under the non-blocking section.
    expect(ratchet.belowThreshold).toHaveLength(1)
    expect(ratchet.hypothesis).toEqual([])
    expect(ratchet.exitCode).toBe(0)
    expect(ratchet.ok).toBe(true)
  })

  test("containment never turns off an unmeasured rule", async () => {
    const report = buildPrecisionReport(await scanCleanCorpus())
    const finding = ruleFinding("quality-ratchet/raw-child-process")
    const ratchet = evaluateRatchet([finding], EMPTY_BASELINE, { blocks: createRatchetGate(report) })
    expect(ratchet.blockers).toHaveLength(1)
    expect(ratchet.exitCode).toBe(1)
  })

  test("without containment the same finding still blocks (control)", () => {
    const finding = ruleFinding("language/typescript/ts-dynamic-eval")
    const ratchet = evaluateRatchet([finding], EMPTY_BASELINE)
    expect(ratchet.blockers).toHaveLength(1)
    expect(ratchet.exitCode).toBe(1)
  })
})
