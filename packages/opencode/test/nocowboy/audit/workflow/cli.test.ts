import { afterEach, describe, expect, test } from "bun:test"
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import yargs from "yargs"
import { AuditCommand, runFull, runPromote, runReport } from "../../../../src/cli/cmd/audit"
import type { SemanticTransport } from "../../../../src/nocowboy/audit/semantic/live"
import { writeBaseline } from "../../../../src/nocowboy/audit/baseline"
import { createFinding } from "../../../../src/nocowboy/audit/finding"
import { runAuditWorkflow } from "../../../../src/nocowboy/audit/workflow"

const FIXTURES = join(import.meta.dir, "fixtures")
const REPO = join(import.meta.dir, "../../../../../..")
const DEFECT_FILE = "packages/app/src/load.py"
const roots: string[] = []

afterEach(() => {
  process.exitCode = 0
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(name: "repo-defect" | "repo-clean"): string {
  const root = mkdtempSync(join(tmpdir(), `nocowboy-audit-cli-${name}-`))
  roots.push(root)
  cpSync(join(FIXTURES, name), root, { recursive: true })
  return root
}

async function full(root: string) {
  return runAuditWorkflow({ root, mode: "full", language: "python", seenPath: null })
}

/** Run the real yargs command tree and return stdout, stderr and exit code. */
async function cli(argv: string[]): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const stdout: string[] = []
  const stderr: string[] = []
  const originalOut = process.stdout.write.bind(process.stdout)
  const originalErr = process.stderr.write.bind(process.stderr)
  const originalLog = console.log
  process.exitCode = 0
  console.log = (...items: unknown[]) => {
    stdout.push(items.map((item) => String(item)).join(" ") + "\n")
  }
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout.push(String(chunk))
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  try {
    const parser = yargs([])
      .scriptName("nocowboy")
      .version("9.9.9")
      .command(AuditCommand)
      .exitProcess(false)
      .showHelpOnFail(false)
      .fail((message, error) => {
        throw error ?? new Error(message)
      })
    await parser.parseAsync(argv)
  } finally {
    process.stdout.write = originalOut
    process.stderr.write = originalErr
    console.log = originalLog
  }
  const exitCode = process.exitCode ?? 0
  process.exitCode = 0
  return { stdout: stdout.join(""), stderr: stderr.join(""), exitCode }
}

describe("CLI", () => {
  test("full, diff and rules run through the real command tree", async () => {
    const root = fixture("repo-defect")
    const baseline = join(root, "baseline.json")
    writeBaseline(baseline, [])

    const rules = await cli(["audit", "rules"])
    expect(rules.exitCode).toBe(0)
    expect(rules.stdout).toContain("quality-ratchet/as-any")

    const fullRun = await cli(["audit", "full", "--root", root, "--language", "python", "--baseline", baseline])
    expect(fullRun.exitCode).toBe(1)
    expect(fullRun.stdout).toContain("py-dynamic-eval")
    expect(fullRun.stdout).toContain("languages without rules: java")

    const diff = await cli([
      "audit",
      "diff",
      "--root",
      root,
      "--changed",
      DEFECT_FILE,
      "--language",
      "python",
      "--baseline",
      baseline,
    ])
    expect(diff.exitCode).toBe(1)
    expect(diff.stdout).toContain("py-dynamic-eval")
    expect(diff.stdout).toContain(DEFECT_FILE)
  })

  test("report --language py filters and still names languages without rules", async () => {
    const root = fixture("repo-defect")
    const file = join(root, "findings.json")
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
        language: "typescript",
        ruleId: "quality-ratchet/as-any",
        ruleVersion: "1.0.0",
        severity: "warning",
        confidence: "confirmed",
        detector: "deterministic",
        path: "a.ts",
        line: 1,
        evidence: ["as any"],
        repro: "run",
        message: "as any",
        symbol: "b",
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
        symbol: "c",
      }),
    ]
    writeFileSync(file, JSON.stringify(findings))

    const filtered = await cli(["audit", "report", "--input", file, "--language", "py"])
    expect(filtered.exitCode).toBe(0)
    expect(filtered.stdout).toContain("[python]")
    expect(filtered.stdout).not.toContain("[typescript]")
    expect(filtered.stdout).toContain("languages without rules: java")

    const all = await cli(["audit", "report", "--input", file])
    expect(all.stdout).toContain("[python]")
    expect(all.stdout).toContain("[typescript]")
    expect(all.stdout).toContain("[java]")
  })

  test("report and promote work through their exported entry points", async () => {
    const root = fixture("repo-defect")
    const result = await full(root)
    const file = join(root, "findings.json")
    writeFileSync(file, JSON.stringify(result.findings))

    const output: string[] = []
    const code = await runReport(
      { input: file, language: "py" },
      { out: (text) => output.push(text), err: (text) => output.push(text) },
    )
    expect(code).toBe(0)
    expect(output.join("\n")).toContain("[python]")

    const promoted = await runPromote(
      { root, input: file, release: "1.23.0" },
      { out: (text) => output.push(text), err: (text) => output.push(text) },
    )
    expect(promoted).toBe(0)
    expect(output.join("\n")).toContain("ticket(s) created")
  })

  test("promote --release works and does not shadow the global --version", async () => {
    const root = fixture("repo-defect")
    const result = await full(root)
    const file = join(root, "findings.json")
    writeFileSync(file, JSON.stringify(result.findings))

    const promoted = await cli(["audit", "promote", "--release", "1.23.0", "--input", file, "--root", root])
    expect(promoted.exitCode).toBe(0)
    expect(promoted.stdout).toContain("ticket(s) created")

    const version = await cli(["--version"])
    expect(version.stdout.trim()).toBe("9.9.9")
    expect(version.exitCode).toBe(0)
  })

  test("full --semantic runs the configured model without --semantic-output", async () => {
    const root = fixture("repo-defect")
    const output: string[] = []
    const transport: SemanticTransport = {
      async call() {
        return {
          text: JSON.stringify({
            findings: [
              {
                claim: "eval trusts the caller's input",
                file: DEFECT_FILE,
                line: 2,
                evidence: ["load() passes `raw` straight to eval"],
                repro: "load('__import__(\"os\").system(\"id\")')",
                confidence: "hypothesis",
                requirementId: "req.profile.module.root",
              },
            ],
          }),
          costUsd: 0.001,
          model: "test/model",
        }
      },
    }

    const errors: string[] = []
    await runFull(
      { root, language: "python", semantic: true, json: true },
      { out: (text) => output.push(text), err: (text) => errors.push(text) },
      { semanticTransport: transport, semanticSettings: { model: "test/model" } },
    )

    expect(errors.join("\n")).not.toContain("semantic")
    const parsed = JSON.parse(output.join("")) as {
      semantic?: { findings?: Array<{ detector: string; confidence: string }>; costUsd?: number; elapsedMs?: number; text?: string }
    }
    expect(parsed.semantic?.findings?.[0]?.detector).toBe("semantic")
    expect(parsed.semantic?.findings?.[0]?.confidence).toBe("hypothesis")
    expect(parsed.semantic?.costUsd).toBeCloseTo(0.001)
    expect(parsed.semantic?.elapsedMs).toBeGreaterThanOrEqual(0)
    expect(parsed.semantic?.text).toContain("1 finding(s)")
    expect(parsed.semantic?.text).toContain("semantic run:")
  })

  test("full --semantic consumes the attested agent output", async () => {
    const root = fixture("repo-defect")
    const verdicts = join(root, "verdicts.json")
    writeFileSync(
      verdicts,
      JSON.stringify({
        findings: [
          {
            claim: "eval trusts input",
            file: DEFECT_FILE,
            line: 2,
            evidence: ["eval(raw)"],
            repro: "run load",
            confidence: "hypothesis",
            requirementId: "req.profile.module.root",
          },
        ],
      }),
    )
    const baseline = join(root, "baseline.json")
    writeBaseline(baseline, [])
    const run = await cli([
      "audit",
      "full",
      "--root",
      root,
      "--language",
      "python",
      "--baseline",
      baseline,
      "--semantic",
      "--semantic-output",
      verdicts,
    ])
    expect(run.stdout).toContain("semantic coverage")
    expect(run.stdout).toContain("python")
  })
})

describe("/audit slash command", () => {
  test("is registered under .nocowboy/command and documents every required mode", () => {
    const text = readFileSync(join(REPO, ".nocowboy/command/audit.md"), "utf-8")
    expect(text.startsWith("---")).toBe(true)
    expect(text).toContain("description:")
    expect(text).toContain("when:")
    for (const mode of ["full", "diff", "rules", "report", "promote"]) expect(text).toContain(mode)
    expect(text).toContain("nocowboy audit project-audit")
    expect(text).toContain("nocowboy audit report")
  })
})
