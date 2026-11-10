import { beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildReleaseReport, type ReleaseReportDeps } from "@/nocowboy/audit/release-report"
import {
  evaluateReleaseQualityGate,
  buildSelfAuditGate,
  type ReleaseQualityGate,
} from "@/nocowboy/audit/quality-gate"
import { measureStackCorpus, type StackCorpusMetrics, type StackCorpusReport } from "@/nocowboy/audit/quality-gate/stack-corpus"
import { runSemanticCorpus, type SemanticCorpusRun } from "@/nocowboy/audit/semantic/corpus"
import type { AuditWorkflowResult } from "@/nocowboy/audit/workflow"
import type { PrecisionReport } from "@/nocowboy/audit/precision"

let run: SemanticCorpusRun
let stacks: StackCorpusReport

beforeAll(async () => {
  run = await runSemanticCorpus()
  stacks = await measureStackCorpus()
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

function workflow(): AuditWorkflowResult {
  return {
    mode: "full",
    root: ".",
    findings: [],
    groups: [],
    coverage: { languages: [], unknownLanguages: [], findings: 0 },
    withRules: [],
    withoutRules: [],
    targets: [],
    changed: [],
    graph: {
      findings: 0,
      stats: { files: 0, structuredFiles: 0, findings: 0, selfReexports: 0, durationMs: 0 },
      selfReexports: { statements: 0, files: [] },
    },
    precision: { ok: true, cases: 0, false: 0, downgraded: [] },
    sections: { confirmed: [], hypothesis: [], unchecked: [] },
    stacks: {
      findings: [],
      detection: { stacks: [], unsupported: [], packages: 0 },
      coverage: [],
      rules: [],
      prompts: [],
    },
    uncoveredChanged: [],
    incomplete: false,
    exitCode: 0,
    ratchet: {
      ok: true,
      exitCode: 0,
      comparison: { newFindings: [], legacyFindings: [], fixed: [], unseen: [], outOfScope: [], ok: true },
      blockers: [],
      belowThreshold: [],
      hypothesis: [],
      counts: { baseline: 0, current: 0, new: 0, legacy: 0, fixed: 0 },
    },
  }
}

function precision(): PrecisionReport {
  return {
    cases: 0,
    cleanCases: 0,
    defectCases: 0,
    findings: 0,
    confirmed: 0,
    false: 0,
    ok: true,
    downgraded: [],
    rules: [],
  }
}

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "quality-report-"))
  const write = (path: string, content: string): void => {
    mkdirSync(join(root, path, ".."), { recursive: true })
    writeFileSync(join(root, path), content, "utf-8")
  }
  write("packages/opencode/package.json", JSON.stringify({ name: "nocowboy-tui", version: "9.9.9" }))
  write("src/a.ts", "export const a = 1\n")
  write("scripts/audit-baseline.json", JSON.stringify({ version: 1, findings: [] }))
  write("scripts/audit-workflow-baseline.json", JSON.stringify({ version: 1, findings: [] }))
  write("scripts/audit-boundary-baseline.json", JSON.stringify({ version: 1, findings: [] }))
  return root
}

function deps(gate: ReleaseQualityGate): ReleaseReportDeps {
  return {
    runWorkflow: async () => workflow(),
    precision: async () => precision(),
    qualityGate: async () => gate,
    gitText: (args) => (args[0] === "rev-parse" ? "abc123def456" : undefined),
    now: new Date("2026-11-10T00:00:00Z"),
  }
}

describe("release report quality gate section", () => {
  test("renders the measured gate, its coverage and the trend line", async () => {
    const root = fixture()
    const gate = await buildSelfAuditGate({ root, run, stackCorpus: stacks })
    const result = await buildReleaseReport(
      { root, version: "9.9.9", date: "2026-11-10", write: false },
      deps(gate),
    )
    expect(result.markdown).toContain("## Audit quality gate (self-audit)")
    expect(result.markdown).toContain("- Status: **PASS**")
    expect(result.markdown).toContain("### Domains")
    expect(result.markdown).toContain("### StackPack corpora")
    expect(result.markdown).toContain("### Profiles (RISE / PM4 / NoCowboy / mobile / Rust GUI)")
    expect(result.markdown).toContain("Evidence invariant:")
    expect(result.markdown).toContain("## Baseline and shrink")
  })

  test("renders a missing corpus as a gap and an incomplete status", async () => {
    const root = fixture()
    const broken: StackCorpusReport = {
      ...stacks,
      packs: stacks.packs.map((pack) => (pack.id === "express" ? zeroPack("express") : pack)),
    }
    const gate = evaluateReleaseQualityGate({ run, stackCorpus: broken })
    expect(gate.status).toBe("incomplete")
    const result = await buildReleaseReport(
      { root, version: "9.9.9", date: "2026-11-10", write: false },
      deps(gate),
    )
    expect(result.markdown).toContain("- Status: **INCOMPLETE**")
    expect(result.markdown).toContain("### Unchecked scopes (no corpus, never a pass)")
    expect(result.markdown).toContain("stack express: no corpus case")
  })
})
