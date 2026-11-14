import { afterEach, describe, expect, test } from "bun:test"
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AUDIT_BASELINES, writeBaseline } from "../../../../src/nocowboy/audit/baseline"
import { createFinding } from "../../../../src/nocowboy/audit/finding"
import {
  MERGE_GATE_EXIT_CLEAN,
  MERGE_GATE_EXIT_FINDINGS,
  MERGE_GATE_EXIT_INCOMPLETE,
  mergeGateScriptArgs,
  mergeGateScriptPath,
  runMergeGate,
  selectChangedFiles,
} from "../../../../src/nocowboy/audit/merge-gate"
import { runAuditWorkflow } from "../../../../src/nocowboy/audit/workflow"
import { finding } from "../fixtures"

const FIXTURES = join(import.meta.dir, "fixtures")
const REPO = join(import.meta.dir, "../../../../../..")
const CI_SCRIPT = join(REPO, "scripts", "audit-ci.ts")
const DEFECT_FILE = "packages/app/src/load.py"
const SAFE_SOURCE = "import json\n\n\ndef load(raw):\n    return json.loads(raw)\n"

const roots: string[] = []

afterEach(() => {
  process.exitCode = 0
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(name: "repo-defect" | "repo-clean"): string {
  const root = mkdtempSync(join(tmpdir(), `nocowboy-merge-gate-${name}-`))
  roots.push(root)
  cpSync(join(FIXTURES, name), root, { recursive: true })
  const baseline = join(root, "scripts", "audit-workflow-baseline.json")
  mkdirSync(join(root, "scripts"), { recursive: true })
  writeBaseline(baseline, [])
  return root
}

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
  }
  return new TextDecoder().decode(result.stdout).trim()
}

describe("selectChangedFiles", () => {
  test("reads the working tree, the index and a base ref", () => {
    const root = mkdtempSync(join(tmpdir(), "nocowboy-merge-gate-git-"))
    roots.push(root)
    git(root, "init", "-b", "main")
    git(root, "config", "user.email", "test@example.com")
    git(root, "config", "user.name", "Test")
    writeFileSync(join(root, "committed.ts"), "export const a = 1\n")
    git(root, "add", "-A")
    git(root, "commit", "-m", "base")

    writeFileSync(join(root, "committed.ts"), "export const a = 2\n")
    writeFileSync(join(root, "untracked.ts"), "export const b = 1\n")
    expect(selectChangedFiles({ root })).toEqual(["committed.ts", "untracked.ts"])

    writeFileSync(join(root, "staged.ts"), "export const c = 1\n")
    git(root, "add", "staged.ts")
    expect(selectChangedFiles({ root, staged: true })).toEqual(["staged.ts"])

    git(root, "add", "committed.ts")
    git(root, "commit", "-m", "change")
    // Both files landed in that commit: the base selection is HEAD~1...HEAD.
    expect(selectChangedFiles({ root, base: "HEAD~1" })).toEqual(["committed.ts", "staged.ts"])
    expect(selectChangedFiles({ root, explicit: ["./a.ts", "a.ts", "b.py"] })).toEqual(["a.ts", "b.py"])
  })
})

describe("runMergeGate", () => {
  test("a synthetic new finding blocks with file:line and a repro", async () => {
    const root = fixture("repo-defect")
    const result = await runMergeGate({ root, changed: [DEFECT_FILE] })

    expect(result.ok).toBe(false)
    expect(result.outcome).toBe("findings")
    expect(result.exitCode).toBe(MERGE_GATE_EXIT_FINDINGS)
    expect(result.blockers).toHaveLength(1)
    const blocker = result.blockers[0]!
    expect(blocker.path).toBe(DEFECT_FILE)
    expect(blocker.line).toBe(2)
    expect(blocker.ruleId).toBe("language/python/py-dynamic-eval")
    expect(blocker.severity).toBe("error")
    expect(blocker.repro.length).toBeGreaterThan(0)
    expect(result.text).toContain(`${DEFECT_FILE}:2`)
    expect(result.text).toContain("repro:")
    expect(result.text).toContain("next:")
  })

  test("removing the synthetic finding makes the same gate pass", async () => {
    const root = fixture("repo-defect")
    writeFileSync(join(root, DEFECT_FILE), SAFE_SOURCE)
    const result = await runMergeGate({ root, changed: [DEFECT_FILE] })

    expect(result.ok).toBe(true)
    expect(result.outcome).toBe("clean")
    expect(result.exitCode).toBe(MERGE_GATE_EXIT_CLEAN)
    expect(result.blockers).toEqual([])
    expect(result.text).toContain("PASS")
  })

  test("a changed file the audit cannot examine is incomplete, never clean", async () => {
    const root = fixture("repo-defect")
    writeFileSync(join(root, "packages/app/src/Tool.java"), "class Tool {}\n")
    const result = await runMergeGate({ root, changed: ["packages/app/src/Tool.java"] })

    expect(result.ok).toBe(false)
    expect(result.outcome).toBe("incomplete")
    expect(result.exitCode).toBe(MERGE_GATE_EXIT_INCOMPLETE)
    expect(result.uncoveredChanged).toEqual(["packages/app/src/Tool.java"])
    expect(result.text).toContain("INCOMPLETE")
    expect(result.text).toContain("Tool.java")
  })

  test("a docs-only change is a clean no-op that never enters the workflow", async () => {
    const root = fixture("repo-clean")
    let calls = 0
    const result = await runMergeGate({
      root,
      changed: ["docs/guides/audit-merge-gate.md", "README.md", "package.json"],
      // The scan (language detection, graph build, clean-corpus precision) costs
      // tens of seconds; a docs-only commit must not pay for it.
      runWorkflow: (() => {
        calls += 1
        throw new Error("the workflow must not run for a docs-only change")
      }) as typeof runAuditWorkflow,
    })

    expect(calls).toBe(0)
    expect(result.ok).toBe(true)
    expect(result.exitCode).toBe(MERGE_GATE_EXIT_CLEAN)
    expect(result.audited).toBe(0)
    expect(result.changed).toEqual(["README.md", "docs/guides/audit-merge-gate.md", "package.json"])
    expect(result.text).toContain("no changed file is in audit scope")
    expect(result.text).not.toContain("nothing changed since the merge base")
  })

  test("the gate blocks on errors only: warnings are reported, not enforced", async () => {
    const root = fixture("repo-clean")
    let seen: Parameters<typeof runAuditWorkflow>[0] | undefined
    const result = await runMergeGate({
      root,
      changed: [DEFECT_FILE],
      runWorkflow: ((input: Parameters<typeof runAuditWorkflow>[0]) => {
        seen = input
        return runAuditWorkflow(input)
      }) as typeof runAuditWorkflow,
    })

    // A rule that declares `warning` must not stop a merge, or the severity is
    // decorative and a real-but-minor finding gets "fixed" into the baseline.
    expect(seen?.blockingSeverity).toBe("error")
    expect(result.ok).toBe(true)
  })

  test("an audit-scope change still runs the workflow", async () => {
    const root = fixture("repo-clean")
    let calls = 0
    const result = await runMergeGate({
      root,
      changed: [DEFECT_FILE],
      runWorkflow: ((input: Parameters<typeof runAuditWorkflow>[0]) => {
        calls += 1
        return runAuditWorkflow(input)
      }) as typeof runAuditWorkflow,
    })

    expect(calls).toBe(1)
    expect(result.ok).toBe(true)
    expect(result.audited).toBeGreaterThan(0)
  })

  test("nothing changed is a clean no-op without scanning", async () => {
    const root = fixture("repo-clean")
    const result = await runMergeGate({ root, changed: [] })
    expect(result.ok).toBe(true)
    expect(result.exitCode).toBe(MERGE_GATE_EXIT_CLEAN)
    expect(result.changed).toEqual([])
    expect(result.text).toContain("nothing changed")
  })

  test("a diff run never claims untouched baseline entries were fixed", async () => {
    const root = fixture("repo-clean")
    const baseline = join(root, "scripts", "audit-workflow-baseline.json")
    const untouched = createFinding({
      language: "python",
      ruleId: "language/python/py-dynamic-eval",
      ruleVersion: "1.0.0",
      severity: "error",
      confidence: "confirmed",
      detector: "deterministic",
      path: "packages/app/src/elsewhere.py",
      line: 3,
      evidence: ["eval"],
      repro: "scan packages/app/src/elsewhere.py",
      message: "eval",
      symbol: "run",
    })
    writeBaseline(baseline, [untouched])

    const result = await runAuditWorkflow({
      root,
      mode: "diff",
      changed: [DEFECT_FILE],
      seenPath: null,
    })
    expect(result.ratchet.comparison.fixed).toEqual([])
    expect(result.ratchet.comparison.outOfScope).toEqual([untouched.id])
  })

  test("the CI entry point exposes the script path and its arguments", () => {
    const root = fixture("repo-clean")
    expect(mergeGateScriptPath(root)).toBeUndefined()
    const script = join(root, "scripts", "audit-ci.ts")
    writeFileSync(script, "process.exit(0)\n")
    expect(mergeGateScriptPath(root)).toBe(script)
    expect(mergeGateScriptArgs({ root: "/tree", changed: ["./a.ts"], baselinePath: "/b.json" })).toEqual([
      "--root",
      "/tree",
      "--changed",
      "a.ts",
      "--baseline",
      "/b.json",
    ])
    expect(mergeGateScriptArgs({ root: "/tree", mode: "full" })).toEqual(["--root", "/tree", "--full"])
  })
})

describe("scripts/audit-ci.ts", () => {
  function runScript(root: string, changed: string) {
    const result = Bun.spawnSync(["bun", CI_SCRIPT, "--root", root, "--changed", changed], {
      cwd: REPO,
      stdout: "pipe",
      stderr: "pipe",
    })
    return { code: result.exitCode, out: result.stdout.toString() + result.stderr.toString() }
  }

  test("exits 1 on a new finding and 0 once it is fixed", () => {
    const root = fixture("repo-defect")
    const failing = runScript(root, DEFECT_FILE)
    expect(failing.code).toBe(1)
    expect(failing.out).toContain(`${DEFECT_FILE}:2`)
    expect(failing.out).toContain("scan merge gate (diff): FAIL")

    writeFileSync(join(root, DEFECT_FILE), SAFE_SOURCE)
    const passing = runScript(root, DEFECT_FILE)
    expect(passing.code).toBe(0)
    expect(passing.out).toContain("scan merge gate (diff): PASS")
  })

  test("exits 2 when a changed file cannot be examined", () => {
    const root = fixture("repo-defect")
    writeFileSync(join(root, "packages/app/src/Tool.java"), "class Tool {}\n")
    const result = runScript(root, "packages/app/src/Tool.java")
    expect(result.code).toBe(2)
    expect(result.out).toContain("INCOMPLETE")
  })

  /** Over-target graph budget (2 entries, target 1) and clean other detectors. */
  function budgetFixture(): string {
    const root = mkdtempSync(join(tmpdir(), "nocowboy-audit-budget-"))
    roots.push(root)
    mkdirSync(join(root, "scripts"), { recursive: true })
    const detectors = {
      graph: { start: 1, shrink: 0 },
      workflow: { start: 0, shrink: 0 },
      boundary: { start: 0, shrink: 0 },
      structure: { start: 0, shrink: 0 },
      assets: { start: 0, shrink: 0 },
    }
    writeFileSync(
      join(root, "scripts", "audit-baseline-notes.json"),
      JSON.stringify({
        version: 1,
        defaults: { owner: "test-owner", reason: "fixture entry", expires: "2027-01-01" },
        rules: {},
        paths: {},
        ids: {},
        budget: { release: "1.24.0", detectors },
        updates: [],
        prunes: [],
      }),
    )
    writeBaseline(join(root, AUDIT_BASELINES.graph), [
      finding({ path: "packages/app/src/a.ts", symbol: "a" }),
      finding({ path: "packages/app/src/b.ts", symbol: "b" }),
    ])
    for (const kind of ["workflow", "boundary", "structure", "assets"] as const) {
      writeBaseline(join(root, AUDIT_BASELINES[kind]), [])
    }
    return root
  }

  function runBudget(root: string, ...args: string[]) {
    const result = Bun.spawnSync(["bun", CI_SCRIPT, "--root", root, "--release-budget", ...args], {
      cwd: REPO,
      stdout: "pipe",
      stderr: "pipe",
    })
    return { code: result.exitCode, out: result.stdout.toString() + result.stderr.toString() }
  }

  test("release budget informs at the target version without --enforce", () => {
    const result = runBudget(budgetFixture(), "--release-version", "1.24.0")
    expect(result.code).toBe(0)
    expect(result.out).toContain("FAIL over by 1")
    expect(result.out).toContain("informational")
  })

  test("release budget blocks an over-target detector when enforced", () => {
    const result = runBudget(budgetFixture(), "--release-version", "1.24.0", "--enforce")
    expect(result.code).toBe(1)
    expect(result.out).toContain("FAIL over by 1")
  })

  test("release budget stays informational on a hotfix line even when enforced", () => {
    const result = runBudget(budgetFixture(), "--release-version", "1.22.1", "--enforce")
    expect(result.code).toBe(0)
    expect(result.out).toContain("not enforced even with --enforce")
  })

  test("--enforce outside release-budget mode is refused", () => {
    const result = Bun.spawnSync(["bun", CI_SCRIPT, "--enforce"], { cwd: REPO, stdout: "pipe", stderr: "pipe" })
    expect(result.exitCode).toBe(2)
    expect(result.stderr.toString()).toContain("--enforce requires --release-budget")
  })

  test("release budget exits 2 when the budget cannot be verified", () => {
    const root = mkdtempSync(join(tmpdir(), "nocowboy-audit-budget-unverified-"))
    roots.push(root)
    const result = runBudget(root, "--release-version", "1.25.0", "--enforce")
    expect(result.code).toBe(2)
    expect(result.out).toContain("no release budget configured")
  })
})
