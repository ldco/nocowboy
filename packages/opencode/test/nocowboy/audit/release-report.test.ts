import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFinding } from "@/nocowboy/audit/finding"
import {
  buildReleaseReport,
  readReleaseVersion,
  releaseReportPath,
  resolveReportDate,
  type ReleaseReportDeps,
} from "@/nocowboy/audit/release-report"
import type { AuditWorkflowResult } from "@/nocowboy/audit/workflow"
import type { PrecisionReport } from "@/nocowboy/audit/precision"
import { analyzeUiFiles } from "@/nocowboy/audit/ui"
import { auditPuppetMaster, loadPuppetMasterFiles } from "@/nocowboy/audit/stacks/profiles/puppetmaster"

const FINDING = createFinding({
  language: "typescript",
  ruleId: "graph/dead-exports",
  ruleVersion: "1.0.0",
  severity: "warning",
  confidence: "confirmed",
  detector: "deterministic",
  path: "src/a.ts",
  line: 1,
  symbol: "unused",
  evidence: ["exported as `unused`"],
  repro: "bun scripts/graph-audit.ts",
  message: "export `unused` has no consumer",
})

function write(root: string, path: string, content: string): void {
  const full = join(root, path)
  mkdirSync(join(full, ".."), { recursive: true })
  writeFileSync(full, content, "utf-8")
}

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "release-report-"))
  write(root, "packages/opencode/package.json", JSON.stringify({ name: "nocowboy-tui", version: "9.9.9" }))
  write(root, "src/a.ts", "export function unused() {\n  return 1\n}\n")
  write(root, "scripts/audit-baseline.json", JSON.stringify({ version: 1, findings: [FINDING] }))
  write(root, "scripts/audit-workflow-baseline.json", JSON.stringify({ version: 1, findings: [FINDING] }))
  write(root, "scripts/audit-boundary-baseline.json", JSON.stringify({ version: 1, findings: [] }))
  write(
    root,
    "scripts/audit-baseline-notes.json",
    JSON.stringify({
      version: 1,
      defaults: { owner: "test", reason: "fixture", expires: "2027-01-01" },
      rules: {},
      paths: {},
      ids: {},
      budget: {
        release: "9.9.9",
        detectors: {
          graph: { start: 2, shrink: 0.5 },
          workflow: { start: 2, shrink: 0.5 },
          boundary: { start: 0, shrink: 0 },
        },
      },
      updates: [],
      prunes: [],
    }),
  )
  return root
}

function workflow(finding = FINDING, durationMs = 2): AuditWorkflowResult {
  return buildWorkflow([finding], durationMs)
}

function buildWorkflow(findings: readonly typeof FINDING[], durationMs = 2): AuditWorkflowResult {
  return {
    mode: "full",
    root: ".",
    findings: [...findings],
    groups: [],
    coverage: { languages: [], unknownLanguages: [], findings: findings.length },
    withRules: ["typescript"],
    withoutRules: [],
    targets: findings.length > 0 ? ["src/a.ts"] : [],
    changed: [],
    graph: { findings: findings.length, stats: { files: 1, structuredFiles: 1, findings: findings.length, selfReexports: 0, durationMs }, selfReexports: { statements: 0, files: [] } },
    precision: { ok: true, cases: 1, false: 0, downgraded: [] },
    sections: { confirmed: [...findings], hypothesis: [], unchecked: [] },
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
      comparison: { newFindings: [], legacyFindings: [...findings], fixed: [], unseen: [], outOfScope: [], ok: true },
      blockers: [],
      belowThreshold: [],
      hypothesis: [],
      counts: { baseline: 1, current: findings.length, new: 0, legacy: findings.length, fixed: 0 },
    },
  }
}

function precision(): PrecisionReport {
  return {
    cases: 1,
    cleanCases: 1,
    defectCases: 0,
    findings: 1,
    confirmed: 1,
    false: 0,
    ok: true,
    downgraded: [],
    rules: [
      {
        language: "typescript",
        ruleId: "language/typescript/ts-throw-literal",
        label: "typescript/language/typescript/ts-throw-literal",
        hits: 1,
        confirmed: 1,
        false: 0,
        fpRate: 0,
        posture: "blocking",
        fpBudget: 0,
        blocking: true,
        downgraded: false,
      },
    ],
  }
}

function deps(): ReleaseReportDeps {
  return {
    runWorkflow: async () => workflow(),
    precision: async () => precision(),
    gitText: (args) => (args[0] === "rev-parse" ? "abc123def456" : undefined),
    now: new Date("2026-11-07T00:00:00Z"),
  }
}

describe("release report", () => {
  test("reads the version from packages/opencode/package.json", () => {
    expect(readReleaseVersion(fixture())).toBe("9.9.9")
  })

  test("falls back to the last commit date when --date is absent", () => {
    const date = resolveReportDate(".", undefined, (args) => (args[0] === "log" ? "2026-11-07" : undefined))
    expect(date).toBe("2026-11-07")
  })

  test("refuses a non-deterministic date", () => {
    expect(() => resolveReportDate(".", undefined, () => undefined)).toThrow(/deterministic date/)
  })

  test("writes the artifact and includes every required section", async () => {
    const root = fixture()
    const result = await buildReleaseReport({ root, version: "9.9.9", date: "2026-11-07" }, deps())

    expect(result.path).toBe(releaseReportPath(root, "9.9.9"))
    expect(readFileSync(result.path, "utf-8")).toBe(result.markdown)
    for (const section of [
      "# NoCowboy 9.9.9 — self-application audit",
      "## Run summary",
      "## Findings by language",
      "## Findings by rule",
      "## Code quality",
      "## DevOps",
      "## Legal (152-ФЗ)",
      "## Design & Styles",
      "## Security",
      "## Confirmed findings",
      "## Hypothesis findings",
      "## Unchecked zones",
      "## Baseline and shrink",
      "## Precision (clean corpus)",
      "## Adversarial verification",
      "## Reproduction",
    ]) {
      expect(result.markdown).toContain(section)
    }
    expect(result.markdown).toContain("| `graph` | 1 | 1 |")
    // The run summary states what part of the findings is confirmed evidence.
    expect(result.markdown).toContain("confirmed share 100.0%")
    expect(result.markdown).toContain("not run: no independent verifier attestation")
  })

  test("renders the UI/UX section from the workflow result", async () => {
    const root = fixture()
    const ui = analyzeUiFiles([{ path: "src/Page.tsx", source: `<img src="x.png" />\n` }], {
      attestations: [
        { controlId: "screen-reader-walkthrough", witness: "QA", date: "2026-11-01", reference: "run #7" },
      ],
    })
    const result = await buildReleaseReport(
      { root, version: "9.9.9", date: "2026-11-07", write: false },
      { ...deps(), runWorkflow: async () => ({ ...workflow(), ui }) },
    )
    expect(result.markdown).toContain("## UI/UX and accessibility (WCAG 2.2)")
    expect(result.markdown).toContain("`a11y/img-alt-missing`")
    expect(result.markdown).toContain("`screen-reader-walkthrough` [checked]")
    expect(result.markdown).toContain("attestation: QA / 2026-11-01 / run #7")
    expect(result.markdown).toContain("`loading`: [unchecked]")
  })

  test("renders the PM4 section only when the opt-in flag is on", async () => {
    const root = fixture()
    write(root, "package.json", JSON.stringify({ name: "puppetmaster-4", scripts: { check: "echo ok" } }))
    write(root, "src/project/pm.config.ts", "export const project = {}\n")
    const calls: boolean[] = []
    const off = await buildReleaseReport(
      { root, version: "9.9.9", date: "2026-11-07", write: false },
      {
        ...deps(),
        runPuppetMaster: async (input) => {
          calls.push(input.runGates)
          return undefined
        },
      },
    )
    expect(calls).toEqual([])
    expect(off.markdown).not.toContain("## PuppetMaster 4 profile")

    const on = await buildReleaseReport(
      { root, version: "9.9.9", date: "2026-11-07", write: false, puppetmaster: true },
      {
        ...deps(),
        runPuppetMaster: async (input) => {
          calls.push(input.runGates)
          return auditPuppetMaster({
            root: input.root,
            files: loadPuppetMasterFiles(input.root),
            runner: async () => ({ exitCode: 0, output: "ok" }),
          })
        },
      },
    )
    expect(calls).toEqual([true])
    expect(on.markdown).toContain("## PuppetMaster 4 profile")
    expect(on.markdown).toContain("pass 1")
  })

  test("renders self re-exports as coverage and never as an import cycle", async () => {
    const root = fixture()
    const coverage = createFinding({
      language: "typescript",
      ruleId: "graph/self-reexport",
      ruleVersion: "1.0.0",
      severity: "info",
      confidence: "hypothesis",
      detector: "deterministic",
      path: "src/bus/index.ts",
      line: 3,
      symbol: "Bus",
      evidence: ['self re-export: `export ... from "."`', "the specifier resolves to the same file (src/bus/index.ts)"],
      repro: "bun scripts/graph-audit.ts",
      message: "re-exports itself as the `Bus` namespace (convention, not a cycle)",
    })
    const base = buildWorkflow([])
    const run = async (): Promise<AuditWorkflowResult> => ({
      ...base,
      findings: [coverage],
      graph: {
        findings: 1,
        stats: { files: 1, structuredFiles: 1, findings: 1, selfReexports: 1, durationMs: 1 },
        selfReexports: { statements: 1, files: ["src/bus/index.ts"] },
      },
      sections: { confirmed: [], hypothesis: [coverage], unchecked: [] },
    })

    const result = await buildReleaseReport(
      { root, version: "9.9.9", date: "2026-11-07", write: false },
      { ...deps(), runWorkflow: run },
    )

    expect(result.markdown).toContain("## Self re-exports (namespace convention)")
    expect(result.markdown).toContain("1 namespace re-export(s) in 1 file(s)")
    expect(result.markdown).toContain("`src/bus/index.ts`")
    // The accepted convention is coverage, never a confirmed "imports itself" line.
    expect(result.markdown).not.toContain("imports itself")
  })

  test("is idempotent for the same version, date and commit even when the run duration changes", async () => {
    const root = fixture()
    let run = 0
    const base = deps()
    const runWorkflow = async () => {
      run += 1
      // Wall-clock timing differs between runs; it must never reach the report.
      return buildWorkflow([FINDING], run === 1 ? 2 : 999_999)
    }
    const first = await buildReleaseReport(
      { root, version: "9.9.9", date: "2026-11-07", write: false },
      { ...base, runWorkflow },
    )
    const second = await buildReleaseReport(
      { root, version: "9.9.9", date: "2026-11-07", write: false },
      { ...base, runWorkflow },
    )
    expect(second.markdown).toBe(first.markdown)
    expect(first.markdown).not.toContain("999999ms")
  })

  test("the baseline reference supplies the before side and fixed ids", async () => {
    const root = fixture()
    // The current baseline is empty (as if it was already pruned); the
    // reference has one entry, which the scan no longer reports.
    write(root, "scripts/audit-baseline.json", JSON.stringify({ version: 1, findings: [] }))
    const result = await buildReleaseReport(
      { root, version: "9.9.9", date: "2026-11-07", baselineRef: "v1", write: false },
      {
        ...deps(),
        runWorkflow: async () => buildWorkflow([]),
        gitText: (args) => {
          if (args[0] === "rev-parse") return "abc123def456"
          if (args[0] === "show") return JSON.stringify({ version: 1, findings: [FINDING] })
          return undefined
        },
      },
    )
    expect(result.detectors.find((detector) => detector.kind === "graph")?.fixed).toBe(1)
    expect(result.markdown).toContain("Reference baseline:** `v1`")
  })

  test("marks every confirmed finding when no attestation file is supplied", async () => {
    const root = fixture()
    const result = await buildReleaseReport({ root, version: "9.9.9", date: "2026-11-07", write: false }, deps())

    expect(result.adversarial.supplied).toBe(false)
    expect(result.adversarial.confirmedFindings).toBe(1)
    expect(result.adversarial.attested).toBe(0)
    expect(result.adversarial.unattested).toBe(1)
    expect(result.adversarial.missing.map((entry) => entry.id)).toEqual([FINDING.id])
    // "not run" is never silent: the section states the confirmed count and
    // names the finding that has no verdict.
    expect(result.markdown).toContain("Confirmed findings without a verdict: 1")
    expect(result.markdown).toContain("Confirmed findings with no verdict (1):")
    expect(result.markdown).toContain(FINDING.id)
    expect(result.markdown).toContain("1 confirmed finding(s) have no independent verdict")
  })

  test("discovers the version-keyed attestation file without a manual flag", async () => {
    const root = fixture()
    write(
      root,
      "docs/attestations/9.9.9/audit-confirmed.json",
      JSON.stringify({
        detector: { agent: "audit-detector", model: "provider/detector" },
        attestations: [
          {
            findingId: FINDING.id,
            verdict: "confirmed",
            evidence: ["the export has no consumer"],
            witness: "reviewer",
            at: "2026-11-07T00:00:00Z",
          },
        ],
      }),
    )

    const result = await buildReleaseReport({ root, version: "9.9.9", date: "2026-11-07", write: false }, deps())

    expect(result.adversarial.supplied).toBe(true)
    expect(result.adversarial.confirmedFindings).toBe(1)
    expect(result.adversarial.attested).toBe(1)
    expect(result.adversarial.unattested).toBe(0)
    expect(result.markdown).toContain("Confirmed findings with a verdict: 1")
    expect(result.markdown).toContain("every confirmed finding received a recorded verdict")
    expect(result.markdown).toContain("--attestations <file>")
  })

  test("names the confirmed findings that a partial attestation file leaves without a verdict", async () => {
    const root = fixture()
    const second = createFinding({
      language: "typescript",
      ruleId: "graph/unreachable-symbols",
      ruleVersion: "1.0.0",
      severity: "warning",
      confidence: "confirmed",
      detector: "deterministic",
      path: "src/b.ts",
      line: 2,
      symbol: "orphan",
      evidence: ["no reference from any entry point"],
      repro: "bun scripts/graph-audit.ts",
      message: "symbol `orphan` is unreachable",
    })
    const run = async (): Promise<AuditWorkflowResult> => buildWorkflow([FINDING, second])

    const result = await buildReleaseReport(
      {
        root,
        version: "9.9.9",
        date: "2026-11-07",
        write: false,
        attestations: JSON.stringify({
          detector: { agent: "audit-detector", model: "provider/detector" },
          attestations: [
            {
              findingId: FINDING.id,
              verdict: "rejected",
              evidence: ["the export is consumed through the plugin registry"],
              reason: "dynamic consumer",
              witness: "reviewer",
              at: "2026-11-07T00:00:00Z",
            },
          ],
        }),
      },
      { ...deps(), runWorkflow: run },
    )

    expect(result.adversarial.confirmedFindings).toBe(2)
    expect(result.adversarial.attested).toBe(1)
    expect(result.adversarial.unattested).toBe(1)
    expect(result.adversarial.missing.map((entry) => entry.id)).toEqual([second.id])
    expect(result.markdown).toContain("Confirmed findings with no verdict (1):")
    expect(result.markdown).toContain(second.id)
  })

  test("--require-verdicts refuses a report with unverified confirmed findings", async () => {
    const root = fixture()
    await expect(
      buildReleaseReport(
        { root, version: "9.9.9", date: "2026-11-07", write: false, requireVerdicts: true },
        deps(),
      ),
    ).rejects.toThrow(/confirmed finding\(s\) have no independent verdict/)
  })

  test("reports adversarial verdicts from an attestation file", async () => {
    const root = fixture()
    const result = await buildReleaseReport(
      {
        root,
        version: "9.9.9",
        date: "2026-11-07",
        write: false,
        attestations: JSON.stringify({
          detector: { agent: "audit-detector", model: "provider/detector" },
          attestations: [
            {
              findingId: FINDING.id,
              verdict: "confirmed",
              evidence: ["the export has no consumer"],
              witness: "reviewer",
              at: "2026-11-07T00:00:00Z",
            },
          ],
        }),
      },
      deps(),
    )
    expect(result.adversarial.supplied).toBe(true)
    expect(result.adversarial.confirmed).toBe(1)
    expect(result.markdown).toContain("Attested findings: 1")
  })
})
