import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import yargs from "yargs"
import { AuditCommand, formatRuleCatalog, runFull, runReport, runRules } from "../../../src/cli/cmd/audit"
import { coreRegistry } from "../../../src/nocowboy/audit/registry"
import { commands } from "../../../src/nocowboy/commands"
import { load } from "../../../src/cli/registry"
import { validateSarif } from "./sarif-validator"
import { finding } from "./fixtures"

const roots: string[] = []

afterEach(() => {
  process.exitCode = 0
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Run the real yargs command tree and capture stdout/stderr. */
async function cli(argv: string[]): Promise<{ stdout: string; stderr: string }> {
  const stdout: string[] = []
  const stderr: string[] = []
  const originalOut = process.stdout.write.bind(process.stdout)
  const originalErr = process.stderr.write.bind(process.stderr)
  const originalExitCode = process.exitCode
  process.exitCode = 0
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
    process.exitCode = originalExitCode
  }
  return { stdout: stdout.join(""), stderr: stderr.join("") }
}

describe("nocowboy audit rules", () => {
  test("prints the versioned rule catalog", async () => {
    const { stdout } = await cli(["audit", "rules"])
    expect(stdout).toContain("language")
    expect(stdout).toContain("quality-ratchet/as-any")
    expect(stdout).toContain("quality-ratchet/empty-catch-uncommented")
    expect(stdout).toContain("1.0.0")
    expect(stdout).toContain("deterministic")
  })

  test("prints the catalog as JSON with --json", async () => {
    const { stdout } = await cli(["audit", "rules", "--json"])
    const payload = JSON.parse(stdout) as { rules: Array<{ id: string; version: string }> }
    expect(payload.rules.map((rule) => rule.id)).toContain("quality-ratchet/as-any")
    expect(payload.rules.every((rule) => /^\d+\.\d+\.\d+/.test(rule.version))).toBe(true)
  })

  test("formatRuleCatalog stays aligned and lists every rule", () => {
    const lines = formatRuleCatalog(coreRegistry().rules()).split("\n")
    expect(lines).toHaveLength(coreRegistry().size + 1)
    expect(lines[0]).toContain("scope")
  })
})

describe("nocowboy audit report", () => {
  test("--json prints valid SARIF 2.1.0 JSON (critical)", async () => {
    const { stdout } = await cli(["audit", "report", "--json"])
    const sarif = JSON.parse(stdout)
    expect(validateSarif(sarif)).toEqual([])
    expect(sarif.version).toBe("2.1.0")
  })

  test("reports findings from --input and normalizes unknown languages", async () => {
    const root = mkdtempSync(join(tmpdir(), "nocowboy-audit-cli-"))
    roots.push(root)
    const file = join(root, "findings.json")
    writeFileSync(file, JSON.stringify([finding(), finding({ language: "cobol", symbol: "PROGRAM-ID" })]))

    const json = await cli(["audit", "report", "--json", "--input", file])
    const sarif = JSON.parse(json.stdout)
    expect(validateSarif(sarif)).toEqual([])
    expect(sarif.runs[0].results).toHaveLength(2)
    expect(sarif.runs[0].results[1].properties.language).toBe("unknown")

    const text = await cli(["audit", "report", "--input", file])
    expect(text.stdout).toContain("WARNING")
    expect(text.stdout).toContain("confirmed")
    expect(text.stdout).toContain("coverage: 1 finding(s) in unknown language (cobol)")
  })

  test("a malformed input file fails with a diagnostic instead of invalid output", async () => {
    const root = mkdtempSync(join(tmpdir(), "nocowboy-audit-cli-"))
    roots.push(root)
    const file = join(root, "broken.json")
    writeFileSync(file, '{"not":"findings"}')
    const { stdout, stderr } = await cli(["audit", "report", "--json", "--input", file])
    expect(stdout).toBe("")
    expect(stderr).toContain("expected a JSON array")
  })

  test("runReport writes SARIF through an injected sink", async () => {
    const output: string[] = []
    const code = await runReport(
      { json: true },
      { out: (text) => output.push(text), err: (text) => output.push(text) },
    )
    expect(code).toBe(0)
    expect(validateSarif(JSON.parse(output[0]!))).toEqual([])
  })

  test("runRules writes the catalog through an injected sink", () => {
    const output: string[] = []
    expect(runRules({}, { out: (text) => output.push(text), err: (text) => output.push(text) })).toBe(0)
    expect(output[0]).toContain("quality-ratchet/as-any")
  })
})

describe("nocowboy audit project-audit --report", () => {
  test("writes docs/audit/<date>-project-audit.md and names it in the output", async () => {
    const root = mkdtempSync(join(tmpdir(), "nocowboy-audit-report-"))
    roots.push(root)
    const { stdout, stderr } = await cli(["audit", "full", "--root", root, "--date", "2026-01-02", "--report", "--no-audit"])
    expect(stderr).toBe("")
    expect(stdout).toContain("Project audit: PASS")
    const path = join(root, "docs", "audit", "2026-01-02-project-audit.md")
    expect(existsSync(path)).toBe(true)
    const report = readFileSync(path, "utf-8")
    expect(report).toContain("project audit report")
    expect(report).toContain("## Run summary")
    expect(report).toContain("nocowboy audit project-audit --report --date 2026-01-02")
  })
})

describe("nocowboy audit baseline", () => {
  test("checks a non-repository root and exits 0 on an empty tree", async () => {
    const root = mkdtempSync(join(tmpdir(), "nocowboy-audit-baseline-"))
    roots.push(root)
    const { stdout, stderr } = await cli(["audit", "baseline", "--graph", "--check", "--root", root])
    expect(stderr).toBe("")
    expect(stdout).toContain("audit baseline graph")
    expect(stdout).toContain("OK (no new findings)")
  })
})

describe("CLI wiring", () => {
  test("audit is registered in both the lazy registry and the command barrel", async () => {
    expect((await load("audit"))?.command).toBe("audit")
    expect((commands as Array<{ command?: string }>).some((command) => command.command === "audit")).toBe(true)
  })
})

describe("nocowboy audit precision", () => {
  test("prints the per-rule precision table", async () => {
    const { stdout } = await cli(["audit", "precision"])
    expect(stdout).toContain("hits")
    expect(stdout).toContain("confirmed")
    expect(stdout).toContain("false")
    expect(stdout).toContain("typescript/boundary/unvalidated-input")
    expect(stdout).toContain("result: OK (no false positives)")
  })

  test("--json prints the machine-readable precision report", async () => {
    const { stdout } = await cli(["audit", "precision", "--json"])
    const payload = JSON.parse(stdout) as { ok: boolean; false: number; rules: Array<{ blocking: boolean }> }
    expect(payload.ok).toBe(true)
    expect(payload.false).toBe(0)
    expect(payload.rules.some((rule) => rule.blocking)).toBe(true)
  })

  test("--gate proves every blocking rule has clean-corpus evidence", async () => {
    const { stdout, stderr } = await cli(["audit", "precision", "--gate"])
    expect(stdout).toContain("result: OK")
    expect(stderr).toBe("")
    expect(process.exitCode ?? 0).toBe(0)
  })

  test("the rule catalog exposes the blocking posture", async () => {
    const { stdout } = await cli(["audit", "rules"])
    expect(stdout.split("\n")[0]).toContain("blocking")
  })
})

describe("nocowboy audit project-audit --report artifact", () => {
  test("one command writes the full report and its sidecars", async () => {
    const root = mkdtempSync(join(tmpdir(), "nocowboy-audit-full-report-"))
    roots.push(root)
    const packageDir = join(root, "packages", "opencode")
    mkdirSync(packageDir, { recursive: true })
    writeFileSync(join(packageDir, "package.json"), JSON.stringify({ name: "nocowboy-tui", version: "9.9.9" }))
    const { stdout, stderr } = await cli([
      "audit",
      "full",
      "--root",
      root,
      "--report",
      "--date",
      "2026-11-07",
      "--no-audit",
    ])
    expect(stderr).toBe("")
    const report = join(root, "docs", "audit", "2026-11-07-project-audit.md")
    expect(stdout).toContain("Project audit: PASS")
    expect(stdout).toContain(`report: ${report}`)
    expect(stdout).toContain("sidecars:")
    const markdown = readFileSync(report, "utf-8")
    expect(markdown).toContain("# NoCowboy 9.9.9 — project audit report")
    expect(markdown).toContain("## Findings by domain")
    expect(markdown).toContain("## Cost and latency")
    expect(markdown).toContain("## Reproduction")
    expect(readFileSync(join(root, "docs", "audit", "2026-11-07-project-audit.json"), "utf-8")).toContain('"variant": "full"')
    const sarif = JSON.parse(readFileSync(join(root, "docs", "audit", "2026-11-07-project-audit.sarif.json"), "utf-8"))
    expect(validateSarif(sarif)).toEqual([])
  })
})

describe("nocowboy audit project-audit --report guards", () => {
  test("refuses a language-filtered report instead of misreading the baselines", async () => {
    const output: string[] = []
    const code = await runFull(
      { root: ".", report: true, language: "typescript" },
      { out: (text) => output.push(text), err: (text) => output.push(text) },
    )
    expect(code).toBe(1)
    expect(output.join("")).toContain("unfiltered full run")
  })
})
