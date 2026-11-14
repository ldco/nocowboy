import { afterEach, describe, expect, test } from "bun:test"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadBaseline, writeBaseline } from "../../../../src/nocowboy/audit/baseline"
import { createFinding, dedupeFindings } from "../../../../src/nocowboy/audit/finding"
import { evaluateRatchet } from "../../../../src/nocowboy/audit/ratchet"
import { promoteConfirmedFindings } from "../../../../src/nocowboy/audit/tickets"
import { buildReportCoverage, renderWorkflowText, runAuditWorkflow } from "../../../../src/nocowboy/audit/workflow"
import type { SemanticAgent } from "../../../../src/nocowboy/audit/semantic/runner"

const FIXTURES = join(import.meta.dir, "fixtures")
const roots: string[] = []

afterEach(() => {
  process.exitCode = 0
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Copy a fixture tree into a throwaway root so promotions never touch the repo. */
function fixture(name: "repo-defect" | "repo-clean"): string {
  const root = mkdtempSync(join(tmpdir(), `nocowboy-audit-workflow-${name}-`))
  roots.push(root)
  cpSync(join(FIXTURES, name), root, { recursive: true })
  return root
}

/** The reviewed annotations are mandatory; a temp root needs its own store. */
function writeNotes(root: string): string {
  const path = join(root, "scripts", "audit-baseline-notes.json")
  mkdirSync(join(root, "scripts"), { recursive: true })
  writeFileSync(
    path,
    JSON.stringify(
      {
        version: 1,
        defaults: {
          owner: "test-owner",
          reason: "legacy fixture entry",
          expires: "2027-01-01",
          introduced: "2026-01-01",
        },
        rules: {},
        paths: {},
        ids: {},
        updates: [],
        prunes: [],
      },
      null,
      2,
    ) + "\n",
    "utf-8",
  )
  return path
}

const DEFECT_FILE = "packages/app/src/load.py"
const DEFECT_SOURCE = 'def load(raw):\n    return eval(raw)\n'
const SAFE_SOURCE = 'import json\n\n\ndef load(raw):\n    return json.loads(raw)\n'

async function full(root: string, extra: Record<string, unknown> = {}) {
  return runAuditWorkflow({ root, mode: "full", language: "python", ...extra })
}

describe("audit project-audit", () => {
  test("finds the language-pack defect and reports honest coverage", async () => {
    const root = fixture("repo-defect")
    const result = await full(root)

    expect(result.findings.map((item) => item.ruleId)).toContain("language/python/py-dynamic-eval")
    expect(result.findings.every((item) => item.confidence === "confirmed")).toBe(true)
    expect(result.withRules).toContain("python")
    expect(result.withRules).toContain("typescript")
    expect(result.withoutRules).toContain("java")
    expect(result.ratchet.ok).toBe(false)
    expect(result.exitCode).toBe(1)
  })

  test("a clean fixture ratchets clean against an empty baseline", async () => {
    const root = fixture("repo-clean")
    const baseline = join(root, "baseline.json")
    writeBaseline(baseline, [])
    const result = await full(root, { baselinePath: baseline })
    expect(result.findings).toEqual([])
    expect(result.ratchet.ok).toBe(true)
    expect(result.exitCode).toBe(0)
  })
})

describe("ratchet", () => {
  test("blocks a new finding and reports a fixed old one", async () => {
    const root = fixture("repo-clean")
    const baseline = join(root, "baseline.json")
    writeBaseline(baseline, [])

    const clean = await full(root, { baselinePath: baseline })
    expect(clean.ratchet.ok).toBe(true)

    const extra = join(root, "packages/app/src/extra.py")
    writeFileSync(extra, DEFECT_SOURCE)
    const regressed = await full(root, { baselinePath: baseline })
    expect(regressed.ratchet.ok).toBe(false)
    expect(regressed.ratchet.counts.new).toBe(1)
    expect(regressed.exitCode).toBe(1)

    // Accept the current tree as the reviewed baseline: the same finding is
    // now legacy and no longer blocks.
    writeBaseline(baseline, regressed.findings)
    const accepted = await full(root, { baselinePath: baseline })
    expect(accepted.ratchet.ok).toBe(true)
    expect(accepted.ratchet.counts.legacy).toBe(1)

    rmSync(extra)
    const fixed = await full(root, { baselinePath: baseline })
    expect(fixed.ratchet.ok).toBe(true)
    expect(fixed.ratchet.counts.fixed).toBe(1)
    expect(fixed.exitCode).toBe(0)
  })

  test("a full run prints a shrink report with the fixed id and its age", async () => {
    const root = fixture("repo-clean")
    const baseline = join(root, "baseline.json")
    const stale = createFinding({
      language: "python",
      ruleId: "language/python/py-dynamic-eval",
      ruleVersion: "1.0.0",
      severity: "error",
      confidence: "confirmed",
      detector: "deterministic",
      path: "packages/app/src/removed.py",
      line: 1,
      evidence: ["eval(raw)"],
      repro: "run load",
      message: "eval runs arbitrary code",
      symbol: "removed",
    })
    writeBaseline(baseline, [stale])
    writeNotes(root)

    const result = await full(root, { baselinePath: baseline })
    expect(result.ratchet.counts.fixed).toBe(1)
    expect(result.shrink?.fixed.map((item) => item.id)).toEqual([stale.id])
    expect(result.shrink?.fixed[0]?.ageDays).toBeGreaterThan(0)

    const text = renderWorkflowText(result)
    expect(text).toContain("shrink report [workflow]")
    expect(text).toContain(stale.id)
    expect(text).toContain("top rules:")
  })

  test("minSeverity: error keeps a new warning visible without blocking", () => {
    const warning = createFinding({
      language: "any",
      ruleId: "x/warn",
      ruleVersion: "1.0.0",
      severity: "warning",
      confidence: "confirmed",
      detector: "deterministic",
      path: "a.py",
      line: 1,
      symbol: "warn",
      evidence: ["evidence"],
      repro: "repro",
      message: "a warning",
    })

    // Default: every new confirmed finding blocks.
    expect(evaluateRatchet([warning], { version: 1, findings: [] }).blockers).toHaveLength(1)

    // The merge gate blocks on errors; the warning stays visible.
    const errorsOnly = evaluateRatchet([warning], { version: 1, findings: [] }, { minSeverity: "error" })
    expect(errorsOnly.blockers).toEqual([])
    expect(errorsOnly.belowThreshold.map((finding) => finding.id)).toEqual([warning.id])
  })

  test("rejects a baseline with duplicate ids instead of hiding a defect", () => {
    const entry = { id: "af_00000000000000000000000000000000", ruleId: "r", path: "a.py" }
    expect(() => evaluateRatchet([], { version: 1, findings: [entry, { ...entry }] })).toThrow(/duplicate/)
  })
})

describe("stable ids and dedupe", () => {
  test("the same finding across runs keeps one id and one ticket", async () => {
    const root = fixture("repo-defect")
    const first = await full(root)
    const second = await full(root)
    expect(second.findings.map((item) => item.id)).toEqual(first.findings.map((item) => item.id))
    expect(new Set(first.findings.map((item) => item.id)).size).toBe(first.findings.length)

    const one = createFinding({
      language: "python",
      ruleId: "language/python/py-dynamic-eval",
      ruleVersion: "1.0.0",
      severity: "error",
      confidence: "confirmed",
      detector: "deterministic",
      path: DEFECT_FILE,
      line: 2,
      evidence: ["eval(raw)"],
      repro: "run load",
      message: "eval runs arbitrary code",
      symbol: "load",
    })
    const two = createFinding({
      language: "python",
      ruleId: "language/python/py-dynamic-eval",
      ruleVersion: "1.0.0",
      severity: "error",
      confidence: "confirmed",
      detector: "deterministic",
      path: DEFECT_FILE,
      line: 2,
      evidence: ["a second observation"],
      repro: "run load",
      message: "eval runs arbitrary code",
      symbol: "load",
    })
    expect(dedupeFindings([one, two])).toHaveLength(1)
    expect(dedupeFindings([one, two])[0]?.evidence.length).toBe(2)
  })
})

describe("findings to backlog tickets", () => {
  test("a confirmed finding creates exactly one backlog file and leaves the roadmap alone", async () => {
    const root = fixture("repo-defect")
    const roadmapBefore = readFileSync(join(root, "docs/roadmap.json"), "utf-8")
    const result = await full(root)
    const promoted = promoteConfirmedFindings({ root, findings: result.findings, version: "1.23.0" })

    expect(promoted.created).toHaveLength(1)
    const ticket = promoted.created[0]!
    const file = join(root, ticket.path)
    expect(existsSync(file)).toBe(true)
    const text = readFileSync(file, "utf-8")
    expect(text).toContain("[audit]")
    expect(text).toContain("**Severity:** error")
    expect(text).toContain("**Repro:**")
    expect(text).toContain(ticket.id)
    // The file is the human inbox entry: no import, no working directory.
    expect(existsSync(join(root, "docs/backlog/working"))).toBe(false)
    expect(readFileSync(join(root, "docs/roadmap.json"), "utf-8")).toBe(roadmapBefore)

    const again = promoteConfirmedFindings({ root, findings: result.findings, version: "1.23.0" })
    expect(again.created).toHaveLength(0)
    expect(again.skipped).toHaveLength(1)
    expect(readFileSync(join(root, "docs/roadmap.json"), "utf-8")).toBe(roadmapBefore)
  })

  test("E2E: defect → finding → item → fix → finding gone", async () => {
    const root = fixture("repo-defect")
    const baseline = join(root, "baseline.json")
    const before = await full(root, { baselinePath: baseline })
    expect(before.findings.length).toBeGreaterThan(0)
    writeBaseline(baseline, before.findings)

    const promoted = promoteConfirmedFindings({ root, findings: before.findings, version: "1.23.0" })
    expect(promoted.created).toHaveLength(1)

    writeFileSync(join(root, DEFECT_FILE), SAFE_SOURCE)
    const after = await full(root, { baselinePath: baseline })
    expect(after.findings).toEqual([])
    expect(after.ratchet.ok).toBe(true)
    expect(after.ratchet.counts.fixed).toBe(1)
  })
})

describe("semantic pass", () => {
  test("the production pipeline consumes the semantic module with a fake agent", async () => {
    const root = fixture("repo-defect")
    const agent: SemanticAgent = {
      async analyze() {
        return [
          {
            claim: "eval trusts the caller's input",
            file: DEFECT_FILE,
            line: 2,
            evidence: ["load() passes `raw` straight to eval"],
            repro: "load('__import__(\"os\").system(\"id\")')",
            confidence: "hypothesis",
            requirementId: "req.profile.module.root",
          },
        ]
      },
    }
    const result = await runAuditWorkflow({ root, mode: "full", semantic: { agent } })
    expect(result.semantic?.coverage.checked.some((id) => id.endsWith(":python"))).toBe(true)
    expect(result.semantic?.coverage.unchecked.some((id) => id.endsWith(":java"))).toBe(true)
    expect(result.semantic?.findings).toHaveLength(1)
    expect(result.semantic?.findings[0]?.detector).toBe("semantic")
    expect(result.semantic?.findings[0]?.confidence).toBe("hypothesis")
    expect(result.incomplete).toBe(true)
  })

  test("a rejected claim is reported instead of becoming a finding", async () => {
    const root = fixture("repo-defect")
    const agent: SemanticAgent = {
      async analyze() {
        return [{ claim: "no evidence", file: DEFECT_FILE, line: 2, evidence: [], repro: "", confidence: "hypothesis" }]
      },
    }
    const result = await runAuditWorkflow({ root, mode: "full", language: "python", semantic: { agent } })
    expect(result.semantic?.findings).toEqual([])
    // One rejected claim per routed cell: the same claim is judged by every
    // specialist that owns the file.
    expect(result.semantic?.rejected.length).toBeGreaterThanOrEqual(1)
    expect(result.semantic?.rejected.every((entry) => entry.problems.some((problem) => problem.includes("evidence")))).toBe(true)
  })
})

describe("report grouping", () => {
  test("groups by language and names languages without rules", () => {
    const findings = [
      createFinding({
        language: "python",
        ruleId: "language/python/py-dynamic-eval",
        ruleVersion: "1.0.0",
        severity: "error",
        confidence: "confirmed",
        detector: "deterministic",
        path: "a.py",
        line: 1,
        evidence: ["eval"],
        repro: "run",
        message: "eval",
        symbol: "a",
      }),
      createFinding({
        language: "java",
        ruleId: "language/java/unsafe",
        ruleVersion: "1.0.0",
        severity: "warning",
        confidence: "hypothesis",
        detector: "deterministic",
        path: "a.java",
        line: 1,
        evidence: ["unsafe"],
        repro: "run",
        message: "unsafe",
        symbol: "b",
      }),
    ]
    const coverage = buildReportCoverage(findings)
    expect(coverage.groups.map((group) => group.language)).toEqual(["java", "python"])
    expect(coverage.withoutRules).toContain("java")
    expect(coverage.withRules).toContain("python")
  })
})

describe("seen state", () => {
  test("records stable ids so a re-run reports no new findings", async () => {
    const root = fixture("repo-defect")
    const seenPath = join(root, ".nocowboy/audit/seen.json")
    const first = await full(root, { seenPath })
    expect(first.seen?.new).toBe(1)
    expect(first.seen?.known).toBe(0)
    expect(existsSync(seenPath)).toBe(true)

    const second = await full(root, { seenPath })
    expect(second.seen?.new).toBe(0)
    expect(second.seen?.known).toBe(1)
    expect(second.findings.map((item) => item.id)).toEqual(first.findings.map((item) => item.id))

    writeFileSync(join(root, "packages/app/src/extra.py"), DEFECT_SOURCE)
    const third = await full(root, { seenPath })
    expect(third.seen?.new).toBe(1)
    expect(third.seen?.known).toBe(1)
  })
})

describe("workflow baseline update", () => {
  test("accepts the current findings, then reports a fixed finding", async () => {
    const root = fixture("repo-clean")
    const baseline = join(root, "scripts/audit-workflow-baseline.json")
    const extra = join(root, "packages/app/src/extra.py")
    writeFileSync(extra, DEFECT_SOURCE)
    writeNotes(root)

    const blocked = await runAuditWorkflow({ root, mode: "full", baselinePath: baseline })
    expect(blocked.ratchet.ok).toBe(false)
    expect(blocked.exitCode).toBe(1)

    const accepted = await runAuditWorkflow({
      root,
      mode: "full",
      baselinePath: baseline,
      updateBaseline: true,
      updateReason: "test growth",
    })
    expect(accepted.baselineUpdated?.count).toBe(1)
    expect(accepted.ratchet.ok).toBe(true)
    expect(accepted.exitCode).toBe(0)
    expect(existsSync(baseline)).toBe(true)

    const legacy = await runAuditWorkflow({ root, mode: "full", baselinePath: baseline })
    expect(legacy.ratchet.ok).toBe(true)
    expect(legacy.ratchet.counts.legacy).toBe(1)

    rmSync(extra)
    const fixed = await runAuditWorkflow({ root, mode: "full", baselinePath: baseline })
    expect(fixed.ratchet.ok).toBe(true)
    expect(fixed.ratchet.counts.fixed).toBe(1)
    expect(fixed.exitCode).toBe(0)
  })

  test("update is a union: entries for files this tree cannot see survive", async () => {
    const root = fixture("repo-clean")
    const baseline = join(root, "baseline.json")
    const invisible = createFinding({
      language: "typescript",
      ruleId: "graph/dead-exports",
      ruleVersion: "1.0.0",
      severity: "warning",
      confidence: "hypothesis",
      detector: "deterministic",
      path: "packaging/mcp-servers/git/src/prompts.ts",
      line: 1,
      evidence: ["no consumer"],
      repro: "bun scripts/graph-audit.ts",
      message: "export is unused",
      symbol: "prompts",
    })
    writeBaseline(baseline, [invisible])
    writeFileSync(join(root, "packages/app/src/extra.py"), DEFECT_SOURCE)
    writeNotes(root)

    const accepted = await runAuditWorkflow({
      root,
      mode: "full",
      baselinePath: baseline,
      updateBaseline: true,
      updateReason: "test growth",
    })
    expect(accepted.baselineUpdated?.preserved).toBe(1)
    expect(accepted.baselineUpdated?.added).toBe(1)
    const after = loadBaseline(baseline)
    expect(after.findings.map((entry) => entry.id)).toContain(invisible.id)
    expect(after.findings).toHaveLength(2)
  })

  test("refuses to update without a reason", async () => {
    const root = fixture("repo-defect")
    const baseline = join(root, "baseline.json")
    writeNotes(root)
    await expect(
      runAuditWorkflow({ root, mode: "full", baselinePath: baseline, updateBaseline: true }),
    ).rejects.toThrow(/requires --reason/)
  })

  test("the shrink report still lists a fix while growth is accepted", async () => {
    const root = fixture("repo-clean")
    const baseline = join(root, "baseline.json")
    const stale = createFinding({
      language: "python",
      ruleId: "language/python/py-dynamic-eval",
      ruleVersion: "1.0.0",
      severity: "error",
      confidence: "confirmed",
      detector: "deterministic",
      path: "packages/app/src/removed.py",
      line: 1,
      evidence: ["eval(raw)"],
      repro: "run load",
      message: "eval runs arbitrary code",
      symbol: "removed",
    })
    writeBaseline(baseline, [stale])
    writeNotes(root)
    writeFileSync(join(root, "packages/app/src/extra.py"), DEFECT_SOURCE)

    const result = await runAuditWorkflow({
      root,
      mode: "full",
      baselinePath: baseline,
      updateBaseline: true,
      updateReason: "accept the new finding, keep the fix visible",
    })
    // The union preserved the stale entry, and the shrink report names the fix
    // relative to the baseline the run was gated against.
    expect(result.shrink?.fixed.map((item) => item.id)).toEqual([stale.id])
  })

  test("refuses to update the baseline from a filtered run", async () => {
    const root = fixture("repo-defect")
    await expect(full(root, { updateBaseline: true })).rejects.toThrow(/unfiltered full run/)
  })
})
