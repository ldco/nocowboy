import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { AuditWorkflowResult } from "../../../src/nocowboy/audit/workflow"
import { runAuditWorkflow } from "../../../src/nocowboy/audit/workflow"
import type { PrecisionReport } from "../../../src/nocowboy/audit/precision"
import { buildReleaseReport } from "../../../src/nocowboy/audit/release-report"
import { runFullAuditReport } from "../../../src/nocowboy/audit/full-report"
import type { SourceFile } from "../../../src/nocowboy/audit/contract/domain/types"
import {
  NOCOWBOY_ARTIFACTS,
  NOCOWBOY_CONVENTIONS,
  NOCOWBOY_NATIVE_GATES,
  NOCOWBOY_RULE_IDS,
  NOCOWBOY_RULES,
  detectNoCowboyProject,
  packageTestGates,
  renderNoCowboySection,
  renderNoCowboySummary,
  runNativeGates,
  scanNoCowboyProject,
  type GateRunner,
  type NativeGateSpec,
  type NoCowboyProfileResult,
} from "../../../src/nocowboy/audit/stacks/profiles/nocowboy"
import { coreRegistry } from "../../../src/nocowboy/audit/registry"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-profile-"))
  roots.push(root)
  for (const [path, source] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, source)
  }
  return root
}

function sources(files: Record<string, string>): SourceFile[] {
  return Object.entries(files).map(([path, source]) => ({ path, source }))
}

function rulesOf(result: NoCowboyProfileResult): string[] {
  return result.findings.map((entry) => entry.ruleId)
}

const CLI_BAD = "export function log(password: string) {\n  console.log(password)\n}\n"
const CLI_GOOD = "export function log() {\n  console.log(\"ok\")\n}\n"
const ESCAPE_BAD = "export function show(input: string) {\n  process.stdout.write(`value: ${input}`)\n}\n"
const ESCAPE_GOOD = "export function show(input: string) {\n  process.stdout.write(`value: ${escape(input)}`)\n}\n"
const SOLID_BAD = "export function Title(props: { title: string }) {\n  const { title } = props\n  return title\n}\n"
const SOLID_GOOD = "export function Title(props: { title: string }) {\n  return () => props.title\n}\n"
const EFFECT_BAD = "export const fail = () => Effect.fail(\"boom\")\n"
const EFFECT_GOOD = "export const fail = () => Effect.fail(new AppError({ message: \"boom\" }))\n"
const PARSER_BAD = [
  'import { Parser } from "web-tree-sitter"',
  "export async function parseAll(files: readonly string[]) {",
  "  for (const file of files) {",
  "    const parser = new Parser()",
  "    parser.parse(file)",
  "  }",
  "}",
  "",
].join("\n")
const PARSER_GOOD = [
  'import { Parser } from "web-tree-sitter"',
  "export async function loadAll(languages: readonly string[]) {",
  "  for (const language of languages) {",
  "    const parser = new Parser()",
  "    parser.setLanguage(language)",
  "  }",
  "}",
  "",
].join("\n")
const OTEL_PII_BAD = "span.setAttribute(\"user.email\", email)\n"
const OTEL_PII_GOOD = "span.setAttribute(\"session.id\", sessionID)\n"
const OTEL_RETENTION_BAD = "const processor = new BatchSpanProcessor(exporter)\n"
const OTEL_RETENTION_GOOD =
  "const processor = new BatchSpanProcessor(exporter, { maxQueueSize: 1024, maxExportBatchSize: 128 })\n"

describe("detection and artifact composition", () => {
  test("detects the NoCowboy repository and composes every artifact", () => {
    const files = sources({
      "nocowboy.json": "{}",
      "turbo.json": "{}",
      "bun.lock": "",
      "packages/opencode/package.json": "{}",
      "packages/opencode/src/a.ts": "export const a = 1\n",
      "packages/nutausik/package.json": "{}",
      "packages/nutausik/src/server.ts": "export const server = 1\n",
      "packages/plugin/package.json": "{}",
      "packages/plugin/src/a.ts": "export const a = 1\n",
      "packages/ui/package.json": "{}",
      "packages/ui/src/a.ts": "export const a = 1\n",
      "packages/nocowboy-indexing/package.json": "{}",
      "packages/nocowboy-indexing/src/a.ts": "export const a = 1\n",
      "packages/nocowboy-telemetry/package.json": "{}",
      "packages/nocowboy-telemetry/src/a.ts": "export const a = 1\n",
    })

    const detection = detectNoCowboyProject(files)
    expect(detection.detected).toBe(true)
    expect(detection.evidence).toContain("nocowboy.json")
    expect(detection.evidence).toContain("packages/opencode")

    const result = scanNoCowboyProject(files)
    expect(result.detected).toBe(true)
    expect(result.artifacts.map((artifact) => artifact.id)).toEqual(
      NOCOWBOY_ARTIFACTS.map((artifact) => artifact.id),
    )
    for (const artifact of result.artifacts) {
      expect(artifact.status).toBe("checked")
      expect(artifact.files).toBeGreaterThan(0)
      expect(artifact.ranChecks.length).toBeGreaterThan(0)
    }
  })

  test("does not claim a plain TypeScript project", () => {
    const files = sources({
      "package.json": JSON.stringify({ name: "generic" }),
      "src/app.ts": "export const add = (a: number, b: number) => a + b\n",
    })
    const detection = detectNoCowboyProject(files)
    expect(detection.detected).toBe(false)
    const result = scanNoCowboyProject(files)
    expect(result.detected).toBe(false)
    expect(result.findings).toEqual([])
    expect(result.artifacts.every((artifact) => artifact.status === "empty")).toBe(true)
  })

  test("every new rule is registered in the core registry", () => {
    const registry = coreRegistry()
    for (const rule of NOCOWBOY_RULES) expect(registry.get("any", rule.id)?.id).toBe(rule.id)
  })

  test("the conventions name the required stack classes", () => {
    expect(NOCOWBOY_CONVENTIONS.map((convention) => convention.id).sort()).toEqual(
      [
        "bun-typescript",
        "cli-tui",
        "effect-contracts",
        "indexing",
        "mcp-tools",
        "observability",
        "solid-reactivity",
        "sqlite",
      ].sort(),
    )
  })
})

describe("artifact checks: bad and good cases", () => {
  test("CLI/TUI: a secret in a log and an unescaped terminal write fire; clean output does not", () => {
    const bad = run(project({
      "nocowboy.json": "{}",
      "packages/opencode/package.json": "{}",
      "packages/opencode/src/log.ts": CLI_BAD,
      "packages/opencode/src/show.ts": ESCAPE_BAD,
    }))
    expect(rulesOf(bad)).toContain("rise/cli-secret-in-log")
    expect(rulesOf(bad)).toContain("rise/cli-escape-injection")

    const good = run(project({
      "nocowboy.json": "{}",
      "packages/opencode/package.json": "{}",
      "packages/opencode/src/log.ts": CLI_GOOD,
      "packages/opencode/src/show.ts": ESCAPE_GOOD,
    }))
    expect(rulesOf(good)).not.toContain("rise/cli-secret-in-log")
    expect(rulesOf(good)).not.toContain("rise/cli-escape-injection")
    expect(good.findings).toEqual([])
  })

  test("MCP service: a tool without a schema fires; a schema-bearing tool does not", () => {
    const bad = run(project({
      "nocowboy.json": "{}",
      "packages/nutausik/package.json": "{}",
      "packages/nutausik/src/tools.ts": [
        "server.tool(\"search\", async () => ({ content: [] }))",
        "",
      ].join("\n"),
    }))
    expect(rulesOf(bad)).toContain("rise/mcp-tool-without-schema")

    const good = run(project({
      "nocowboy.json": "{}",
      "packages/nutausik/package.json": "{}",
      "packages/nutausik/src/tools.ts": [
        "server.tool(\"search\", { inputSchema: z.object({ query: z.string() }) }, async () => ({ content: [] }))",
        "",
      ].join("\n"),
    }))
    expect(rulesOf(good)).not.toContain("rise/mcp-tool-without-schema")
  })

  test("library/SDK: an empty catch fires; a rethrowing catch does not", () => {
    const bad = run(project({
      "nocowboy.json": "{}",
      "packages/plugin/package.json": "{}",
      "packages/plugin/src/a.ts": "export function f() {\n  try {\n    g()\n  } catch {\n  }\n}\n",
    }))
    expect(rulesOf(bad)).toContain("quality-ratchet/empty-catch-uncommented")

    const good = run(project({
      "nocowboy.json": "{}",
      "packages/plugin/package.json": "{}",
      "packages/plugin/src/a.ts":
        "export function f() {\n  try {\n    g()\n  } catch (error) {\n    throw error\n  }\n}\n",
    }))
    expect(rulesOf(good)).not.toContain("quality-ratchet/empty-catch-uncommented")
  })

  test("web UI: an insecure cookie fires; a fully flagged cookie does not", () => {
    const bad = run(project({
      "nocowboy.json": "{}",
      "packages/ui/package.json": "{}",
      "packages/ui/src/server/cookie.ts": "export function set() {\n  return \"Set-Cookie: sid=1\"\n}\n",
    }))
    expect(rulesOf(bad)).toContain("rise/web-cookie-insecure")

    const good = run(project({
      "nocowboy.json": "{}",
      "packages/ui/package.json": "{}",
      "packages/ui/src/server/cookie.ts":
        "export function set() {\n  return \"Set-Cookie: sid=1; HttpOnly; Secure; SameSite=Strict\"\n}\n",
    }))
    expect(rulesOf(good)).not.toContain("rise/web-cookie-insecure")
  })

  test("SolidJS: props destructuring fires; a getter does not", () => {
    const bad = run(project({
      "nocowboy.json": "{}",
      "packages/ui/package.json": "{}",
      "packages/ui/src/title.tsx": SOLID_BAD,
    }))
    expect(rulesOf(bad)).toContain(NOCOWBOY_RULE_IDS.solidPropsDestructure)

    const good = run(project({
      "nocowboy.json": "{}",
      "packages/ui/package.json": "{}",
      "packages/ui/src/title.tsx": SOLID_GOOD,
    }))
    expect(rulesOf(good)).not.toContain(NOCOWBOY_RULE_IDS.solidPropsDestructure)
  })

  test("Effect: a string failure fires; a typed error does not", () => {
    const bad = run(project({
      "nocowboy.json": "{}",
      "packages/opencode/package.json": "{}",
      "packages/opencode/src/fail.ts": EFFECT_BAD,
    }))
    expect(rulesOf(bad)).toContain(NOCOWBOY_RULE_IDS.effectStringFailure)

    const good = run(project({
      "nocowboy.json": "{}",
      "packages/opencode/package.json": "{}",
      "packages/opencode/src/fail.ts": EFFECT_GOOD,
    }))
    expect(rulesOf(good)).not.toContain(NOCOWBOY_RULE_IDS.effectStringFailure)
  })

  test("indexing: a parser built per file fires; a parser per language does not", () => {
    const bad = run(project({
      "nocowboy.json": "{}",
      "packages/nocowboy-indexing/package.json": "{}",
      "packages/nocowboy-indexing/src/parse.ts": PARSER_BAD,
    }))
    expect(rulesOf(bad)).toContain(NOCOWBOY_RULE_IDS.treeSitterParserPerFile)

    const good = run(project({
      "nocowboy.json": "{}",
      "packages/nocowboy-indexing/package.json": "{}",
      "packages/nocowboy-indexing/src/parse.ts": PARSER_GOOD,
    }))
    expect(rulesOf(good)).not.toContain(NOCOWBOY_RULE_IDS.treeSitterParserPerFile)
  })

  test("telemetry: a PII attribute and an unbounded processor fire; clean spans do not", () => {
    const bad = run(project({
      "nocowboy.json": "{}",
      "packages/nocowboy-telemetry/package.json": "{}",
      "packages/nocowboy-telemetry/src/otel.ts": `${OTEL_PII_BAD}${OTEL_RETENTION_BAD}`,
    }))
    expect(rulesOf(bad)).toContain(NOCOWBOY_RULE_IDS.otelPiiAttribute)
    expect(rulesOf(bad)).toContain(NOCOWBOY_RULE_IDS.otelBatchProcessorUnbounded)

    const good = run(project({
      "nocowboy.json": "{}",
      "packages/nocowboy-telemetry/package.json": "{}",
      "packages/nocowboy-telemetry/src/otel.ts": `${OTEL_PII_GOOD}${OTEL_RETENTION_GOOD}`,
    }))
    expect(rulesOf(good)).not.toContain(NOCOWBOY_RULE_IDS.otelPiiAttribute)
    expect(rulesOf(good)).not.toContain(NOCOWBOY_RULE_IDS.otelBatchProcessorUnbounded)
  })

  test("an artifact package with no executable check is unchecked, not clean", () => {
    const files = sources({
      "nocowboy.json": "{}",
      "packages/nocowboy-telemetry/package.json": "{}",
    })
    const result = scanNoCowboyProject(files)
    const telemetry = result.artifacts.find((artifact) => artifact.id === "telemetry")
    expect(telemetry?.status).toBe("unchecked")
    expect(telemetry?.uncheckedChecks).toContain(NOCOWBOY_RULE_IDS.otelPiiAttribute)
  })
})

describe("native gates", () => {
  const gate: NativeGateSpec = {
    id: "typecheck",
    title: "Workspace typecheck",
    command: ["bun", "turbo", "typecheck"],
    cwd: "",
  }

  test("a failing gate becomes a confirmed finding with parsed evidence", () => {
    const root = project({ "package.json": JSON.stringify({ scripts: {}, devDependencies: { turbo: "2.0.0" } }) })
    const runner: GateRunner = ({ cwd }) => ({
      available: true,
      exitCode: 2,
      stdout: "",
      stderr: `${cwd}\nerror TS2322: type is not assignable token=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n  at src/a.ts:3\n`,
    })
    const result = runNativeGates(root, [gate], runner)
    expect(result.gates[0]?.status).toBe("failed")
    const finding = result.findings.find((entry) => entry.ruleId === NOCOWBOY_RULE_IDS.gateFailed)
    expect(finding?.confidence).toBe("confirmed")
    expect(finding?.evidence.some((line) => line.includes("error TS2322"))).toBe(true)
    // A credential in gate output must never reach the committed report.
    expect(finding?.evidence.some((line) => line.includes("ghp_"))).toBe(false)
    expect(finding?.evidence.some((line) => line.includes("<redacted>"))).toBe(true)
  })

  test("a passing gate produces no finding", () => {
    const root = project({ "package.json": JSON.stringify({ scripts: {}, devDependencies: { turbo: "2.0.0" } }) })
    const result = runNativeGates(root, [gate], () => ({ available: true, exitCode: 0, stdout: "ok", stderr: "" }))
    expect(result.gates[0]?.status).toBe("passed")
    expect(result.findings).toEqual([])
  })

  test("an unavailable gate is unchecked and never fabricated as a pass", () => {
    const root = project({ "package.json": JSON.stringify({ scripts: {}, devDependencies: { turbo: "2.0.0" } }) })
    let calls = 0
    const result = runNativeGates(root, [gate], () => {
      calls += 1
      return { available: false, exitCode: null, stdout: "", stderr: "", reason: "binary not found" }
    })
    expect(result.gates[0]?.status).toBe("unchecked")
    expect(result.gates[0]?.evidence.join(" ")).toContain("binary not found")
    expect(result.findings).toEqual([])
    expect(calls).toBe(1)
  })

  test("a missing package script is unchecked without spawning it", () => {
    const root = project({ "package.json": JSON.stringify({ scripts: {} }) })
    let calls = 0
    const result = runNativeGates(
      root,
      [{ id: "test", title: "tests", command: ["bun", "run", "test"], cwd: "" }],
      () => {
        calls += 1
        return { available: true, exitCode: 0, stdout: "", stderr: "" }
      },
    )
    expect(result.gates[0]?.status).toBe("unchecked")
    expect(result.gates[0]?.evidence.join(" ")).toContain("missing package script test")
    expect(calls).toBe(0)
  })

  test("per-package tests are discovered from the workspace manifests", () => {
    const root = project({
      "packages/opencode/package.json": JSON.stringify({ scripts: { test: "bun test" } }),
      "packages/plugin/package.json": JSON.stringify({ scripts: {} }),
    })
    const gates = packageTestGates(root, sources({
      "packages/opencode/package.json": "{}",
      "packages/plugin/package.json": "{}",
    }))
    const opencode = gates.find((entry) => entry.id === "test:packages/opencode")
    const plugin = gates.find((entry) => entry.id === "test:packages/plugin")
    expect(opencode?.unavailableReason).toBeUndefined()
    expect(plugin?.unavailableReason).toContain("no test script")
    // The static gates are the repository's own commands, never rewritten.
    expect(NOCOWBOY_NATIVE_GATES.map((entry) => entry.id)).toContain("typecheck")
    expect(NOCOWBOY_NATIVE_GATES.find((entry) => entry.id === "typecheck")?.command).toEqual([
      "bun",
      "turbo",
      "typecheck",
    ])
  })
})

describe("profile report section", () => {
  test("renders detection, artifacts, conventions, gates and findings", () => {
    const result = run(project({
      "nocowboy.json": "{}",
      "turbo.json": "{}",
      "bun.lock": "",
      "packages/opencode/package.json": "{}",
      "packages/opencode/src/log.ts": CLI_BAD,
    }))
    const text = renderNoCowboySection({ ...result, gates: [] }).join("\n")
    expect(text).toContain("## NoCowboy profile")
    expect(text).toContain("`cli-tui`")
    expect(text).toContain("`solid-reactivity`")
    expect(text).toContain("Native gates:")
    expect(text).toContain("Findings (")
    expect(renderNoCowboySummary({ ...result, gates: [] }).startsWith("nocowboy profile:")).toBe(true)
    expect(renderNoCowboySection(undefined)).toEqual([])
  })
})

describe("workflow and release report integration", () => {
  test("runAuditWorkflow merges profile findings and gate failures", async () => {
    const root = project({
      "package.json": JSON.stringify({ name: "nocowboy-tui", scripts: { test: "true" } }),
      "nocowboy.json": "{}",
      "packages/opencode/package.json": "{}",
      "packages/opencode/src/log.ts": CLI_BAD,
    })
    const result = await runAuditWorkflow({
      root,
      mode: "full",
      seenPath: null,
      includeGraph: false,
      includeLanguagePacks: false,
      precision: false,
      baselinePath: join(root, "scripts", "audit-workflow-baseline.json"),
      nocowboy: {
        gates: [{ id: "test", title: "tests", command: ["bun", "run", "test"], cwd: "" }],
        gateRunner: () => ({ available: true, exitCode: 1, stdout: "", stderr: "1 test failed" }),
      },
    })
    expect(result.nocowboy?.detected).toBe(true)
    expect(result.nocowboy?.gates[0]?.status).toBe("failed")
    expect(result.findings.some((entry) => entry.ruleId === NOCOWBOY_RULE_IDS.gateFailed)).toBe(true)
    expect(result.findings.some((entry) => entry.ruleId === "rise/cli-secret-in-log")).toBe(true)
  })

  test("the release report references the NoCowboy profile section", async () => {
    const root = project({
      "packages/opencode/package.json": JSON.stringify({ name: "nocowboy-tui", version: "9.9.9" }),
      "src/a.ts": "export const a = 1\n",
      "scripts/audit-baseline.json": JSON.stringify({ version: 1, findings: [] }),
      "scripts/audit-workflow-baseline.json": JSON.stringify({ version: 1, findings: [] }),
      "scripts/audit-boundary-baseline.json": JSON.stringify({ version: 1, findings: [] }),
    })
    const profile = run(project({
      "nocowboy.json": "{}",
      "packages/ui/package.json": "{}",
      "packages/ui/src/title.tsx": SOLID_BAD,
    }))
    const result = await buildReleaseReport(
      { root, version: "9.9.9", date: "2026-11-07", write: false },
      {
        runWorkflow: async () => ({ ...workflowBase(), nocowboy: profile }),
        precision: async () => precisionReport(),
        gitText: (args) => (args[0] === "rev-parse" ? "abc123def456" : undefined),
        now: new Date("2026-11-07T00:00:00Z"),
      },
    )
    expect(result.markdown).toContain("## NoCowboy profile")
    expect(result.markdown).toContain("- nocowboy profile:")
    expect(result.markdown).toContain("`solid-reactivity`")
  })

  test("the full docs/audit artifact carries the NoCowboy profile section", async () => {
    const root = project({
      "packages/opencode/package.json": JSON.stringify({ name: "nocowboy-tui", version: "9.9.9" }),
      "src/a.ts": "export const a = 1\n",
      "scripts/audit-baseline.json": JSON.stringify({ version: 1, findings: [] }),
      "scripts/audit-workflow-baseline.json": JSON.stringify({ version: 1, findings: [] }),
      "scripts/audit-boundary-baseline.json": JSON.stringify({ version: 1, findings: [] }),
    })
    const profile = run(project({
      "nocowboy.json": "{}",
      "packages/opencode/package.json": "{}",
      "packages/opencode/src/log.ts": CLI_BAD,
    }))
    const result = await runFullAuditReport(
      { root, date: "2026-11-07", version: "9.9.9", write: false },
      { runWorkflow: async () => ({ ...workflowBase(), nocowboy: profile }) },
    )
    expect(result.ok).toBe(true)
    expect(result.markdown).toContain("## NoCowboy profile")
    expect(result.markdown).toContain("- nocowboy profile:")
    expect(result.markdown).toContain("`rise/cli-secret-in-log`")
  })
})

function run(root: string): NoCowboyProfileResult {
  // Synchronous companion for tests: read files directly, no gates.
  const files: SourceFile[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      const path = full.slice(root.length + 1)
      if (!/\.(?:tsx?|json|lock)$/.test(path)) continue
      files.push({ path, source: readFileSync(full, "utf-8") })
    }
  }
  walk(root)
  return scanNoCowboyProject(files)
}

function workflowBase(): AuditWorkflowResult {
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

function precisionReport(): PrecisionReport {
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
