import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFinding, type AuditFinding } from "../../../src/nocowboy/audit/finding"
import {
  FULL_AUDIT_DIR,
  formatFullAuditReportResult,
  fullAuditReportPath,
  runFullAuditReport,
} from "../../../src/nocowboy/audit/full-report"
import type { AuditWorkflowResult } from "../../../src/nocowboy/audit/workflow"
import { resolveAuditPolicy } from "../../../src/nocowboy/audit/policy/models"
import { staticCapabilities } from "../../../src/nocowboy/audit/policy/capability"
import {
  auditPuppetMaster,
  loadPuppetMasterFiles,
} from "../../../src/nocowboy/audit/stacks/profiles/puppetmaster"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "full-audit-report-"))
  roots.push(root)
  mkdirSync(join(root, "docs"), { recursive: true })
  writeFileSync(join(root, "docs", "roadmap.json"), JSON.stringify({ versions: [], features: [] }))
  return root
}

/** Deterministic git seam: no clock, no repository needed. */
function gitText(args: readonly string[]): string | undefined {
  if (args[0] === "log") return "2026-01-02"
  if (args[0] === "rev-parse") return "abcdef123456"
  return undefined
}

function finding(overrides: Partial<AuditFinding> = {}): AuditFinding {
  return createFinding({
    language: "typescript",
    ruleId: "quality-ratchet/as-any",
    ruleVersion: "1.0.0",
    severity: "warning",
    confidence: "confirmed",
    detector: "deterministic",
    path: "src/a.ts",
    line: 3,
    symbol: "value",
    evidence: ["`as any`"],
    repro: "bun scripts/quality-ratchet.ts",
    message: "`as any` hides a type error",
    ...overrides,
  })
}

function workflow(findings: readonly AuditFinding[] = [finding()], exitCode = 0): AuditWorkflowResult {
  const confirmed = findings.filter((entry) => entry.confidence === "confirmed")
  const hypothesis = findings.filter((entry) => entry.confidence !== "confirmed")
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
    graph: { findings: findings.length, stats: { files: 1, structuredFiles: 1, findings: findings.length, selfReexports: 0, durationMs: 1 }, selfReexports: { statements: 0, files: [] } },
    precision: { ok: true, cases: 1, false: 0, downgraded: [] },
    sections: { confirmed: [...confirmed], hypothesis: [...hypothesis], unchecked: [] },
    stacks: {
      findings: [],
      detection: { stacks: [], unsupported: [], packages: 0 },
      coverage: [],
      rules: [],
      prompts: [],
    },
    uncoveredChanged: [],
    incomplete: false,
    exitCode,
    ratchet: {
      ok: exitCode === 0,
      exitCode,
      comparison: { newFindings: [], legacyFindings: [...findings], fixed: [], unseen: [], outOfScope: [], ok: exitCode === 0 },
      blockers: [],
      belowThreshold: [],
      hypothesis: [],
      counts: { baseline: 0, current: findings.length, new: 0, legacy: findings.length, fixed: 0 },
    },
  }
}

describe("audit model policy", () => {
  test("an invalid policy refuses the agent run before any provider is started", async () => {
    const root = fixture()
    const policy = resolveAuditPolicy({
      effective: { audit: { budget: { on_exceed: "downgrade" } } },
      capabilities: staticCapabilities({}),
    })
    expect(policy.problems.length).toBeGreaterThan(0)
    const result = await runFullAuditReport({ root, write: false }, { policy })
    expect(result.ok).toBe(false)
    expect(result.error ?? "").toContain("audit model policy is invalid")
    expect(result.path).toBeUndefined()
  })
})

describe("the full audit artifact", () => {
  test("renders the PM4 section only when the opt-in flag is on", async () => {
    const root = fixture()
    mkdirSync(join(root, "src", "project"), { recursive: true })
    writeFileSync(join(root, "src", "project", "pm.config.ts"), "export const project = {}\n")
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "puppetmaster-4", scripts: { check: "echo ok" } }))
    const calls: boolean[] = []
    const off = await runFullAuditReport(
      { root, date: "2026-01-02", write: false },
      {
        runWorkflow: async () => workflow([], 0),
        gitText,
        runPuppetMaster: async (input) => {
          calls.push(input.runGates)
          return undefined
        },
      },
    )
    expect(calls).toEqual([])
    expect(off.markdown).not.toContain("## PuppetMaster 4 profile")

    const on = await runFullAuditReport(
      { root, date: "2026-01-02", write: false, puppetmaster: true },
      {
        runWorkflow: async () => workflow([], 0),
        gitText,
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

  test("is a pure function of its data (same input, same bytes)", () => {
    const options = { root: "/repo", date: "2026-01-02", deps: { gitText } }
    return (async () => {
      const first = await runFullAuditReport({ ...options, write: false }, { runWorkflow: async () => workflow(), gitText })
      const second = await runFullAuditReport({ ...options, write: false }, { runWorkflow: async () => workflow(), gitText })
      expect(first.markdown).toBeDefined()
      expect(first.markdown).toBe(second.markdown)
    })()
  })

  test("names every section the feature promises", async () => {
    const root = fixture()
    const result = await runFullAuditReport({ root, date: "2026-01-02" }, { runWorkflow: async () => workflow(), gitText })
    expect(result.ok).toBe(true)
    const markdown = readFileSync(result.path!, "utf-8")
    for (const heading of [
      "project audit report",
      "## Run summary",
      "## Findings by language",
      "## Findings by rule",
      "## Confirmed findings",
      "## Hypothesis findings",
      "## Unchecked zones",
    ]) {
      expect(markdown).toContain(heading)
    }
    expect(markdown).toContain("quality-ratchet/as-any")
    expect(markdown).toContain("`src/a.ts:3`")
  })

  test("writes docs/audit/<date>-project-audit.md under the root", async () => {
    const root = fixture()
    const result = await runFullAuditReport({ root, date: "2026-01-02" }, { runWorkflow: async () => workflow(), gitText })
    expect(result.path).toBe(join(root, FULL_AUDIT_DIR, "2026-01-02-project-audit.md"))
    expect(result.path).toBe(fullAuditReportPath(root, "2026-01-02"))
    expect(existsSync(result.path!)).toBe(true)
  })

  test("derives the date from the last commit, never the wall clock", async () => {
    const root = fixture()
    const result = await runFullAuditReport({ root }, { runWorkflow: async () => workflow(), gitText })
    expect(result.date).toBe("2026-01-02")
    expect(readFileSync(result.path!, "utf-8")).toContain("- **Generated:** 2026-01-02")
  })

  test("carries the workflow verdict and the confirmed finding", async () => {
    const root = fixture()
    const result = await runFullAuditReport({ root, date: "2026-01-02" }, { runWorkflow: async () => workflow([finding()], 1), gitText })
    expect(result.exitCode).toBe(1)
    // The release renderer is the single renderer: the artifact lists the
    // confirmed finding; the verdict itself is returned to the CLI/TUI row.
    expect(readFileSync(result.path!, "utf-8")).toContain("quality-ratchet/as-any")
  })
})

describe("cancellation", () => {
  test("an already-aborted signal writes nothing", async () => {
    const root = fixture()
    const controller = new AbortController()
    controller.abort()
    const result = await runFullAuditReport(
      { root, date: "2026-01-02", signal: controller.signal },
      { runWorkflow: async () => workflow(), gitText },
    )
    expect(result.cancelled).toBe(true)
    expect(existsSync(fullAuditReportPath(root, "2026-01-02"))).toBe(false)
  })

  test("a cancel during the scan writes nothing and keeps the previous report", async () => {
    const root = fixture()
    const path = fullAuditReportPath(root, "2026-01-02")
    mkdirSync(join(root, FULL_AUDIT_DIR), { recursive: true })
    writeFileSync(path, "previous report\n")

    const controller = new AbortController()
    let release!: () => void
    const pending = new Promise<AuditWorkflowResult>((resolve) => {
      release = () => resolve(workflow())
    })
    const promise = runFullAuditReport(
      { root, date: "2026-01-02", signal: controller.signal },
      { runWorkflow: () => pending, gitText },
    )
    controller.abort()
    release()
    const result = await promise

    expect(result.cancelled).toBe(true)
    expect(readFileSync(path, "utf-8")).toBe("previous report\n")
  })

  test("the temp file never survives a successful or cancelled run", async () => {
    const root = fixture()
    const ok = await runFullAuditReport({ root, date: "2026-01-02" }, { runWorkflow: async () => workflow(), gitText })
    expect(ok.ok).toBe(true)
    const written = readdirSync(join(root, FULL_AUDIT_DIR))
    expect(written).toContain("2026-01-02-project-audit.md")
    // The full report ships its machine-readable sidecars next to the markdown.
    expect(written).toContain("2026-01-02-project-audit.json")
    expect(written).toContain("2026-01-02-project-audit.sarif.json")

    const controller = new AbortController()
    let release!: () => void
    const pending = new Promise<AuditWorkflowResult>((resolve) => {
      release = () => resolve(workflow())
    })
    const cancelled = runFullAuditReport(
      { root, date: "2026-01-03", signal: controller.signal },
      { runWorkflow: () => pending, gitText },
    )
    controller.abort()
    release()
    expect((await cancelled).cancelled).toBe(true)
    // No `<date>-audit.md.<pid>.<random>.tmp` left behind.
    expect(readdirSync(join(root, FULL_AUDIT_DIR)).filter((name) => name.endsWith(".tmp"))).toEqual([])
  })

  test("a workflow failure leaves no report behind", async () => {
    const root = fixture()
    const result = await runFullAuditReport(
      { root, date: "2026-01-02" },
      {
        runWorkflow: async () => {
          throw new Error("scan exploded")
        },
        gitText,
      },
    )
    expect(result.ok).toBe(false)
    expect(result.error).toContain("scan exploded")
    expect(existsSync(fullAuditReportPath(root, "2026-01-02"))).toBe(false)
  })
})

describe("no backlog import", () => {
  test("the audit module has no backlog import", () => {
    const source = readFileSync(join(import.meta.dir, "../../../src/nocowboy/audit/full-report.ts"), "utf-8")
    const imports = source.match(/^import[^;]+;$/gm) ?? []
    expect(imports.some((line) => /backlog/i.test(line))).toBe(false)
  })

  test("running the audit leaves the backlog and roadmap untouched", async () => {
    const root = fixture()
    const backlog = join(root, "docs", "backlog", "1.0.0", "ticket.md")
    mkdirSync(join(backlog, ".."), { recursive: true })
    writeFileSync(backlog, "# human inbox\n")
    const roadmap = readFileSync(join(root, "docs", "roadmap.json"), "utf-8")

    await runFullAuditReport({ root, date: "2026-01-02" }, { runWorkflow: async () => workflow(), gitText })

    expect(readFileSync(backlog, "utf-8")).toBe("# human inbox\n")
    expect(readFileSync(join(root, "docs", "roadmap.json"), "utf-8")).toBe(roadmap)
    expect(existsSync(join(root, "docs", "backlog", "working"))).toBe(false)
  })
})

describe("formatFullAuditReportResult", () => {
  test("reports the verdict, path and finding counts", () => {
    expect(
      formatFullAuditReportResult({
        ok: true,
        cancelled: false,
        exitCode: 0,
        findings: 3,
        confirmed: 2,
        hypothesis: 1,
        unchecked: 0,
        layer: "project-audit",
        path: "docs/audit/2026-01-02-project-audit.md",
      }),
    ).toContain("report: docs/audit/2026-01-02-project-audit.md")
  })

  test("a cancelled run never pretends a report exists", () => {
    expect(
      formatFullAuditReportResult({
        ok: false,
        cancelled: true,
        exitCode: 0,
        findings: 0,
        confirmed: 0,
        hypothesis: 0,
        unchecked: 0,
        layer: "project-audit",
      }),
    ).toBe("Audit cancelled — no report was written.")
  })
})
