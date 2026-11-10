import { beforeAll, describe, expect, test } from "bun:test"
import { createFinding, type AuditFinding } from "@/nocowboy/audit/finding"
import { DEFAULT_QUALITY_TARGETS } from "@/nocowboy/audit/quality-gate"
import {
  createQualityRecord,
  evaluateReleaseQualityGate,
  renderReleaseQualityGate,
  toReleaseQualityGateJson,
  type ReleaseQualityGate,
} from "@/nocowboy/audit/quality-gate/release"
import {
  qualityBaselineId,
  type QualityBaselineRecord,
} from "@/nocowboy/audit/quality-gate/baseline"
import { evidenceViolations } from "@/nocowboy/audit/quality-gate/evidence"
import { measureStackCorpus, type StackCorpusMetrics, type StackCorpusReport } from "@/nocowboy/audit/quality-gate/stack-corpus"
import { runSemanticCorpus, type SemanticCorpusRun } from "@/nocowboy/audit/semantic/corpus"

let run: SemanticCorpusRun
let stacks: StackCorpusReport

beforeAll(async () => {
  run = await runSemanticCorpus()
  stacks = await measureStackCorpus()
})

const CONFIRMED = createFinding({
  language: "typescript",
  ruleId: "test/confirmed",
  ruleVersion: "1.0.0",
  severity: "error",
  confidence: "confirmed",
  detector: "deterministic",
  path: "src/a.ts",
  line: 1,
  evidence: ["the defect is on line 1"],
  repro: "bun run scripts/audit-ci.ts",
  message: "a proven defect",
})

function zeroPack(id: string): StackCorpusMetrics {
  return {
    id,
    rules: 0,
    cases: 0,
    cleanCases: 0,
    defectCases: 0,
    findings: 0,
    falsePositives: 0,
    caughtDefects: 0,
    escapedDefects: 0,
    adversarialTotal: 0,
    adversarialConfirmed: 0,
    falseConfirmations: 0,
    ok: false,
    problems: ["no clean corpus case"],
  }
}

function highBaseline(): QualityBaselineRecord {
  const payload: Omit<QualityBaselineRecord, "id"> = {
    targets: DEFAULT_QUALITY_TARGETS,
    overall: {
      kind: "overall",
      target: "overall",
      cases: 10,
      cleanCases: 5,
      defectCases: 5,
      precision: 1,
      recall: 1,
      fpsr: 0,
    },
    scopes: [],
    gaps: [],
  }
  return { id: qualityBaselineId(payload), ...payload }
}

function gate(overrides: Parameters<typeof evaluateReleaseQualityGate>[0] = { run, stackCorpus: stacks }): ReleaseQualityGate {
  return evaluateReleaseQualityGate(overrides)
}

describe("release quality gate", () => {
  test("the shipped corpora pass the default targets", () => {
    const result = gate()
    expect(result.status).toBe("pass")
    expect(result.ok).toBe(true)
    expect(result.blocking).toEqual([])
    expect(result.gaps).toEqual([])
    expect(result.domains.every((row) => row.status === "covered")).toBe(true)
    expect(result.packs.every((row) => row.status === "covered")).toBe(true)
  })

  test("a metric below its target blocks the release and names the scope", () => {
    const result = gate({ run, stackCorpus: stacks, targets: { precision: 1, recall: 1, fpsr: 0 } })
    expect(result.status).toBe("fail")
    expect(result.ok).toBe(false)
    expect(result.blocking.some((problem) => problem.includes("precision"))).toBe(true)
    const text = renderReleaseQualityGate(result)
    expect(text).toContain("audit quality gate: FAIL")
    expect(text).toContain("release blocked:")
    expect(text).toContain("domains:")
    expect(text).toContain("stacks:")
    const json = toReleaseQualityGateJson(result) as { status: string; packs: unknown[]; gaps: string[] }
    expect(json.status).toBe("fail")
    expect(json.packs.length).toBe(result.packs.length)
    expect(json.gaps).toEqual([])
  })

  test("a regression against the stored trend blocks even when every target is met", () => {
    const result = gate({ run, stackCorpus: stacks, history: [highBaseline()] })
    expect(result.status).toBe("fail")
    expect(result.trend.previousId).toBe(highBaseline().id)
    expect(result.trend.regressions.length).toBeGreaterThan(0)
    expect(result.blocking.some((problem) => problem.startsWith("regression:"))).toBe(true)
    // The corpus itself is still above the floors; only the trend fails.
    expect(result.blocking.some((problem) => problem.includes("target"))).toBe(false)
  })

  test("a better run than the baseline is not a regression", () => {
    const worsePayload: Omit<QualityBaselineRecord, "id"> = {
      targets: DEFAULT_QUALITY_TARGETS,
      overall: { ...highBaseline().overall, precision: 0, recall: 0, fpsr: 1 },
      scopes: [],
      gaps: [],
    }
    const worse: QualityBaselineRecord = { id: qualityBaselineId(worsePayload), ...worsePayload }
    const result = gate({ run, stackCorpus: stacks, history: [worse] })
    expect(result.trend.regressions).toEqual([])
    expect(result.status).toBe("pass")
  })

  test("a missing corpus makes the gate incomplete, never a pass", () => {
    const broken: StackCorpusReport = {
      ...stacks,
      packs: stacks.packs.map((pack) => (pack.id === "express" ? zeroPack("express") : pack)),
    }
    const result = gate({ run, stackCorpus: broken })
    expect(result.status).toBe("incomplete")
    expect(result.ok).toBe(false)
    expect(result.gaps).toContain("stack express: no corpus case")
    const text = renderReleaseQualityGate(result)
    expect(text).toContain("unchecked scopes (never a pass):")
  })

  test("a confirmed finding without evidence or repro is impossible at the gate boundary", () => {
    expect(evidenceViolations([CONFIRMED])).toEqual([])
    const unproven = { ...CONFIRMED, evidence: [], repro: "" } as AuditFinding
    expect(evidenceViolations([unproven]).map((violation) => violation.problems)).toEqual([
      ["no evidence", "no repro or attestation"],
    ])
    const result = gate({ run, stackCorpus: stacks, confirmedFindings: [CONFIRMED, unproven] })
    expect(result.status).toBe("fail")
    expect(result.evidence.checked).toBe(2)
    expect(result.evidence.violations).toHaveLength(1)
    expect(result.blocking.some((problem) => problem.startsWith("evidence invariant:"))).toBe(true)
  })

  test("a hypothesis finding is not held to the confirmed invariant", () => {
    const hypothesis = { ...CONFIRMED, confidence: "hypothesis" as const, evidence: [], repro: "" } as AuditFinding
    expect(evidenceViolations([hypothesis])).toEqual([])
  })

  test("an unreadable trend fails the gate instead of passing", () => {
    const result = gate({ run, stackCorpus: stacks, baselineError: "stored trend is unreadable: bad JSON" })
    expect(result.status).toBe("fail")
    expect(result.blocking.some((problem) => problem.includes("stored trend is unreadable"))).toBe(true)
  })

  test("the persisted record names every measured scope in stable order", () => {
    const record = createQualityRecord(gate())
    expect(record.id).toMatch(/^qg_[0-9a-f]{16}$/)
    expect(record.overall.kind).toBe("overall")
    expect(record.scopes.length).toBe(gate().domains.length + gate().packs.length + gate().profiles.length)
    const keys = record.scopes.map((scope) => `${scope.kind}:${scope.target}`)
    expect(keys).toEqual([...keys].sort())
    expect(record.gaps).toEqual([])
  })
})
