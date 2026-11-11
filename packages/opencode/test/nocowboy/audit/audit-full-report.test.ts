import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFinding } from "@/nocowboy/audit/finding"
import {
  buildAuditReport,
  fullReportPath,
  type ReleaseReportDeps,
} from "@/nocowboy/audit/release-report"
import type { AuditWorkflowResult } from "@/nocowboy/audit/workflow"
import type { PrecisionReport } from "@/nocowboy/audit/precision"
import { validateSarif } from "./sarif-validator"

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
  const root = mkdtempSync(join(tmpdir(), "full-report-"))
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
    }),
  )
  return root
}

function buildWorkflow(findings: readonly typeof FINDING[], durationMs: number): AuditWorkflowResult {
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
    cases: 3,
    cleanCases: 2,
    defectCases: 1,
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

function deps(durationMs = 2): ReleaseReportDeps {
  return {
    runWorkflow: async () => buildWorkflow([FINDING], durationMs),
    precision: async () => precision(),
    gitText: (args) => (args[0] === "rev-parse" ? "abc123def456" : undefined),
    now: new Date("2026-11-07T00:00:00Z"),
  }
}

describe("full audit report", () => {
  test("writes docs/audit/<date>-project-audit.md with every required section", async () => {
    const root = fixture()
    const result = await buildAuditReport({ root, variant: "full", version: "9.9.9", date: "2026-11-07" }, deps())

    expect(result.path).toBe(fullReportPath(root, "2026-11-07"))
    expect(result.path).toBe(join(root, "docs", "audit", "2026-11-07-project-audit.md"))
    expect(readFileSync(result.path, "utf-8")).toBe(result.markdown)
    for (const section of [
      "# NoCowboy 9.9.9 — project audit report",
      "## Run summary",
      "## Findings by language",
      "## Findings by rule",
      "## Findings by domain",
      "## Confirmed findings",
      "## Hypothesis findings",
      "## Unchecked zones",
      "## Baseline and shrink",
      "## Precision (clean corpus)",
      "## Adversarial verification",
      "## Performance",
      "## Cost and latency",
      "## Reproduction",
    ]) {
      expect(result.markdown).toContain(section)
    }
    expect(result.markdown).toContain("unchecked zones: **0**")
    expect(result.markdown).toContain(
      `Unchecked domains: **${result.market?.counts.domainsUnchecked}** of ${result.market?.domains.length}`,
    )
    // The domain table groups by the first rule-id segment: `graph/...` -> graph.
    expect(result.markdown).toContain("| `graph` | 1 | 1 |")
    expect(result.markdown).toContain("**Report:** `full`")
    expect(result.markdown).toContain("| source files in scope | 1 |")
    expect(result.markdown).toContain("| detector families | 3 |")
    expect(result.markdown).toContain("not run: no independent verifier attestation")
  })

  test("is byte-identical across runs with different measured durations and clocks", async () => {
    const root = fixture()
    const first = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07", write: false },
      deps(2),
    )
    // A different wall-clock measurement and a different injected `now` must not
    // reach the artifact: the date is the only time input that may appear.
    const second = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07", write: false },
      { ...deps(999_999), now: new Date("2030-01-01T00:00:00Z") },
    )
    expect(second.markdown).toBe(first.markdown)
    expect(first.markdown).not.toContain("999999ms")
    expect(first.markdown).not.toMatch(/\b\d{2}:\d{2}:\d{2}\b/)
  })

  test("sidecars are byte-identical across runs with different measured durations", async () => {
    const root = fixture()
    const first = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07", output: join(root, "out", "a.md") },
      deps(2),
    )
    const second = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07", output: join(root, "out", "b.md") },
      deps(999_999),
    )
    expect(readFileSync(second.sidecars!.json, "utf-8")).toBe(readFileSync(first.sidecars!.json, "utf-8"))
    expect(readFileSync(second.sidecars!.sarif, "utf-8")).toBe(readFileSync(first.sidecars!.sarif, "utf-8"))
    expect(readFileSync(first.sidecars!.json, "utf-8")).not.toContain("durationMs")
  })

  test("the report path never reads Date.now()", async () => {
    const root = fixture()
    const original = Date.now
    Date.now = () => {
      throw new Error("report path read the clock")
    }
    try {
      const result = await buildAuditReport(
        { root, variant: "full", version: "9.9.9", date: "2026-11-07", write: false },
        deps(),
      )
      expect(result.markdown).toContain("## Cost and latency")
    } finally {
      Date.now = original
    }
  })

  test("writes JSON and SARIF sidecars next to the markdown", async () => {
    const root = fixture()
    const result = await buildAuditReport({ root, variant: "full", version: "9.9.9", date: "2026-11-07" }, deps())

    expect(result.sidecars).toBeDefined()
    expect(result.sidecars!.json).toBe(join(root, "docs", "audit", "2026-11-07-project-audit.json"))
    expect(result.sidecars!.sarif).toBe(join(root, "docs", "audit", "2026-11-07-project-audit.sarif.json"))

    const data = JSON.parse(readFileSync(result.sidecars!.json, "utf-8")) as {
      variant: string
      date: string
      findings: number
    }
    expect(data.variant).toBe("full")
    expect(data.date).toBe("2026-11-07")
    expect(data.findings).toBe(1)

    const sarif = JSON.parse(readFileSync(result.sidecars!.sarif, "utf-8"))
    expect(validateSarif(sarif)).toEqual([])
    expect(sarif.runs[0].results).toHaveLength(1)
    expect(sarif.runs[0].tool.driver.version).toBe("9.9.9")
    expect(sarif.runs[0].properties.audit.variant).toBe("full")
  })

  test("derives sidecar paths from a custom output name", async () => {
    const root = fixture()
    const output = join(root, "custom", "manual.md")
    const result = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07", output },
      deps(),
    )
    expect(result.path).toBe(output)
    expect(result.sidecars!.json).toBe(join(root, "custom", "manual.json"))
    expect(result.sidecars!.sarif).toBe(join(root, "custom", "manual.sarif.json"))
  })

  test("its own artifact is a fixed point: a second report over the same tree is byte-identical", async () => {
    const root = fixture()
    write(root, "docs/features/report.md", "See `docs/audit/2026-11-07-project-audit.md`.\n")
    // First run: the real scan over a tree WITHOUT the artifact; it writes it.
    const first = await buildAuditReport({ root, variant: "full", version: "9.9.9", date: "2026-11-07" })
    const firstMarkdown = readFileSync(first.path, "utf-8")
    const firstJson = readFileSync(first.sidecars!.json, "utf-8")
    const firstSarif = readFileSync(first.sidecars!.sarif, "utf-8")
    expect(firstMarkdown).toContain("# NoCowboy")
    // Second run: the same tree now WITH the artifact the first run wrote. The
    // doc cites it; that reference must not change the finding set or the bytes.
    const second = await buildAuditReport({ root, variant: "full", version: "9.9.9", date: "2026-11-07" })
    expect(second.markdown).toBe(firstMarkdown)
    expect(readFileSync(second.sidecars!.json, "utf-8")).toBe(firstJson)
    expect(readFileSync(second.sidecars!.sarif, "utf-8")).toBe(firstSarif)
  })
})

describe("full audit report — no HEAD in the artifact", () => {
  test("never asks git for HEAD and never renders a commit id", async () => {
    const root = fixture()
    const calls: string[] = []
    const at = (head: string): ReleaseReportDeps => ({
      ...deps(),
      gitText: (args) => {
        calls.push(args[0] ?? "")
        return args[0] === "rev-parse" ? head : undefined
      },
    })
    const first = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07", output: join(root, "out", "a.md") },
      at("abc123def456"),
    )
    const firstMarkdown = first.markdown
    const firstSarif = readFileSync(first.sidecars!.sarif, "utf-8")
    // A different HEAD between two runs must not reach the artifact: the commit
    // is not an input, so committing the artifact cannot change its own bytes.
    const second = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07", output: join(root, "out", "b.md") },
      at("0123456789ab"),
    )
    expect(calls).not.toContain("rev-parse")
    expect(second.markdown).toContain("- **Generated:** 2026-11-07")
    expect(second.markdown).not.toContain("Commit:")
    expect(second.markdown).not.toContain("abc123def456")
    expect(second.markdown).not.toContain("0123456789ab")
    const sarif = JSON.parse(readFileSync(second.sidecars!.sarif, "utf-8")) as {
      runs: Array<{ properties: { audit: Record<string, unknown> } }>
    }
    expect(Object.keys(sarif.runs[0]!.properties.audit).sort()).toEqual(["date", "layer", "variant", "version"])
    expect(second.markdown).toBe(firstMarkdown)
    expect(readFileSync(second.sidecars!.sarif, "utf-8")).toBe(firstSarif)
  })
})
