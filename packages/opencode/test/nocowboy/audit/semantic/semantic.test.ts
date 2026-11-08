import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isAuditFinding } from "../../../../src/nocowboy/audit/finding"
import { buildAuditContext } from "../../../../src/nocowboy/audit/context/build"
import { createFileSourceReader } from "../../../../src/nocowboy/audit/context/reader"
import { buildAstGraph } from "../../../../src/nocowboy/knowledge-graph/ast"
import type { GraphSnapshot } from "../../../../src/nocowboy/knowledge-graph/provider"
import type { LanguagePack } from "../../../../src/nocowboy/audit/languages/types"
import { SEMANTIC_PROMPT_SECTIONS, renderSemanticPrompt } from "../../../../src/nocowboy/audit/semantic/prompt"
import { buildSemanticSlice } from "../../../../src/nocowboy/audit/semantic/slice"
import {
  runSemanticSubsystem,
  type SemanticAgent,
  type SemanticAgentRequest,
  type SemanticRunResult,
} from "../../../../src/nocowboy/audit/semantic/runner"
import { buildSemanticCoverage, renderSemanticCoverage } from "../../../../src/nocowboy/audit/semantic/ledger"
import { toSemanticFinding, validateSemanticClaim } from "../../../../src/nocowboy/audit/semantic/validator"
import { finding } from "../fixtures"

const SOURCE_SENTINEL = "WHOLE_FILE_CONTENT_MUST_NOT_LEAK"
const SOURCE_LINE = "return value > 0"

function fixtureProject(): string {
  const root = mkdtempSync(join(tmpdir(), "semantic-audit-"))
  mkdirSync(join(root, "src"), { recursive: true })
  writeFileSync(
    join(root, "src", "other.ts"),
    `export function helper(value: number) {\n  return value * 2\n}\n`,
  )
  writeFileSync(
    join(root, "src", "engine.ts"),
    [
      'import { helper } from "./other"',
      `const SECRET = "${SOURCE_SENTINEL}"`,
      "",
      "export function check(value: number) {",
      `  ${SOURCE_LINE}`,
      "}",
      "",
      "export function run(value: number) {",
      "  return check(value) ? helper(value) : 0",
      "}",
      "",
    ].join("\n"),
  )
  return root
}

function pack(overrides: Partial<LanguagePack> = {}): LanguagePack {
  return {
    language: "typescript",
    title: "TypeScript",
    detection: { extensions: ["ts"], manifests: ["package.json"] },
    parser: { parse: true, definitions: true, calls: true, confidence: "exact" },
    rules: [],
    security: [],
    idioms: ["async work launched from forEach without awaiting", "boolean blind casts at the trust boundary"],
    testConventions: [],
    source: "test",
    version: "1.0.0",
    ...overrides,
  }
}

function memoryGraph(): GraphSnapshot {
  return {
    source: "memory",
    generatedAt: 0,
    nodes: [
      { id: "src/engine.ts", kind: "file", path: "src/engine.ts" },
      { id: "src/engine.ts#run", kind: "symbol", path: "src/engine.ts", name: "run" },
      { id: "src/engine.ts#check", kind: "symbol", path: "src/engine.ts", name: "check" },
      { id: "src/other.ts", kind: "file", path: "src/other.ts" },
    ],
    edges: [
      { from: "src/engine.ts", to: "src/engine.ts#run", kind: "contains", confidence: "exact" },
      { from: "src/engine.ts#run", to: "src/engine.ts#check", kind: "call", confidence: "exact" },
      { from: "src/engine.ts", to: "src/other.ts", kind: "import", confidence: "heuristic" },
    ],
  }
}

function claim(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    claim: "run returns 0 instead of failing when check is inverted",
    file: "src/engine.ts",
    line: 7,
    evidence: ["call edge src/engine.ts#run -> src/engine.ts#check is exact"],
    repro: "bun test src/engine.test.ts",
    confidence: "hypothesis",
    ...overrides,
  }
}

function at<T>(items: readonly T[], index: number): T {
  const value = items[index]
  if (value === undefined) throw new Error(`expected item ${index}`)
  return value
}

function recordingAgent(output: unknown) {
  const requests: SemanticAgentRequest[] = []
  const agent: SemanticAgent = {
    async analyze(request) {
      requests.push(request)
      return output
    },
  }
  return { agent, requests }
}

function forbiddenAgent() {
  const state = { called: false }
  const agent: SemanticAgent = {
    async analyze() {
      state.called = true
      throw new Error("the agent must not run for an unknown language")
    },
  }
  return { agent, state }
}

async function run(options: Partial<Parameters<typeof runSemanticSubsystem>[0]> = {}): Promise<SemanticRunResult> {
  return runSemanticSubsystem({
    subsystem: "src/core",
    language: "typescript",
    files: ["src/engine.ts"],
    graph: memoryGraph(),
    pack: pack(),
    agent: recordingAgent([]).agent,
    ...options,
  })
}

describe("graph slice and agent input", () => {
  test("is built from graph metadata, bounded source context and zone findings", async () => {
    const root = fixtureProject()
    const files = ["src/engine.ts", "src/other.ts"]
    const graph = await buildAstGraph(root, { files })
    const findings = [
      finding({ path: "src/engine.ts", message: "deterministic finding in the zone" }),
      finding({ path: "src/outside.ts", message: "outside the zone" }),
      finding({ path: "src/engine.ts", detector: "semantic", message: "semantic finding is not an input" }),
    ]

    const context = buildAuditContext({
      subsystem: "src",
      language: "typescript",
      zone: files,
      changed: ["src/engine.ts"],
      graph,
      reader: createFileSourceReader(root, files),
    })

    const slice = buildSemanticSlice({ subsystem: "src", language: "typescript", files, graph, findings, context })
    expect(slice.files).toEqual(files)
    expect(slice.symbols.some((symbol) => symbol.name === "run")).toBe(true)
    expect(slice.symbols.some((symbol) => symbol.name === "helper")).toBe(true)
    expect(slice.callEdges.some((edge) => edge.from === "src/engine.ts#run")).toBe(true)
    expect(slice.importEdges.some((edge) => edge.from === "src/engine.ts" && edge.to === "src/other.ts")).toBe(true)
    expect(slice.findings.map((item) => item.message)).toEqual(["deterministic finding in the zone"])
    expect(slice.stats.findings).toBe(1)

    const prompt = renderSemanticPrompt({ language: "typescript", pack: pack(), slice })
    expect(prompt).not.toContain(SOURCE_SENTINEL)
    expect(prompt).toContain(SOURCE_LINE)
    expect(prompt).toContain("[REDACTED:credential]")
    expect(prompt).toContain("src/engine.ts#run")
    expect(prompt).toContain("deterministic finding in the zone")
  })

  test("drops .nocowboy worktrees from the zone", () => {
    const slice = buildSemanticSlice({
      subsystem: "src",
      language: "typescript",
      files: ["src/engine.ts", ".nocowboy/worktrees/x/src/engine.ts"],
      graph: memoryGraph(),
      findings: [finding({ path: "src/engine.ts" }), finding({ path: ".nocowboy/worktrees/x/src/engine.ts" })],
    })
    expect(slice.files).toEqual(["src/engine.ts"])
    expect(slice.findings.map((item) => item.path)).toEqual(["src/engine.ts"])
  })

  test("bounds the slice instead of dumping an unbounded graph", () => {
    const slice = buildSemanticSlice({
      subsystem: "src",
      language: "typescript",
      files: ["src/engine.ts"],
      graph: memoryGraph(),
      limits: { maxSymbols: 1, maxEdges: 1 },
    })
    expect(slice.symbols).toHaveLength(1)
    expect(slice.callEdges).toHaveLength(1)
    expect(slice.stats.truncated).toBe(true)
    expect(slice.stats.symbols).toBe(2)
  })
})

describe("prompt contract", () => {
  test("carries language and pack idioms and forbids style findings", () => {
    const prompt = renderSemanticPrompt({
      language: "typescript",
      pack: pack(),
      slice: buildSemanticSlice({ subsystem: "src", language: "typescript", files: ["src/engine.ts"], graph: memoryGraph() }),
    })
    expect(prompt).toContain(SEMANTIC_PROMPT_SECTIONS.language)
    expect(prompt).toContain(SEMANTIC_PROMPT_SECTIONS.classes)
    expect(prompt).toContain(SEMANTIC_PROMPT_SECTIONS.forbidden)
    expect(prompt).toContain(SEMANTIC_PROMPT_SECTIONS.idioms)
    expect(prompt).toContain(SEMANTIC_PROMPT_SECTIONS.graph)
    expect(prompt).toContain(SEMANTIC_PROMPT_SECTIONS.deterministic)
    expect(prompt).toContain(SEMANTIC_PROMPT_SECTIONS.output)
    expect(prompt).toContain("language: `typescript`")
    expect(prompt).toContain("async work launched from forEach without awaiting")
    expect(prompt).toContain("Style, formatting, naming")
    expect(prompt).toContain("confidence")
    expect(prompt).toContain("repro")
  })
})

describe("validator", () => {
  test("rejects a claim without evidence", () => {
    const result = validateSemanticClaim(claim({ evidence: undefined }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.problems.join(" | ")).toContain("evidence")
  })

  test("rejects empty and whitespace-only evidence", () => {
    for (const evidence of [[], [""], ["   "]]) {
      const result = validateSemanticClaim(claim({ evidence }))
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.problems.join(" | ")).toContain("evidence")
    }
  })

  test("rejects a non-processable or non-positive line", () => {
    for (const line of [0, -1, 1.5, "7"]) {
      const result = validateSemanticClaim(claim({ line }))
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.problems.join(" | ")).toContain("line")
    }
  })

  test("rejects a confidence other than hypothesis", () => {
    const result = validateSemanticClaim(claim({ confidence: "confirmed" }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.problems.join(" | ")).toContain('confidence must be "hypothesis"')
  })

  test("rejects a claim without file:line", () => {
    const missingLine = validateSemanticClaim(claim({ line: undefined }))
    expect(missingLine.ok).toBe(false)
    if (!missingLine.ok) expect(missingLine.problems.join(" | ")).toContain("file:line")

    const missingFile = validateSemanticClaim(claim({ file: undefined }))
    expect(missingFile.ok).toBe(false)
    if (!missingFile.ok) expect(missingFile.problems.join(" | ")).toContain("file:line")
  })

  test("rejects a claim without repro", () => {
    const result = validateSemanticClaim(claim({ repro: " " }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.problems.join(" | ")).toContain("repro")
  })

  test("rejects a claim outside the zone", () => {
    const result = validateSemanticClaim(claim({ file: "src/outside.ts" }), { files: ["src/engine.ts"] })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.problems.join(" | ")).toContain("outside the audited subsystem")
  })

  test("turns a valid claim into a hypothesis semantic finding", () => {
    const result = validateSemanticClaim(claim())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const converted = toSemanticFinding(result.claim, "TypeScript")
    expect(isAuditFinding(converted)).toBe(true)
    expect(converted.detector).toBe("semantic")
    expect(converted.confidence).toBe("hypothesis")
    expect(converted.language).toBe("typescript")
    expect(converted.path).toBe("src/engine.ts")
    expect(converted.line).toBe(7)
    expect(converted.evidence).toEqual(["call edge src/engine.ts#run -> src/engine.ts#check is exact"])
    expect(converted.repro).toBe("bun test src/engine.test.ts")
  })
})

describe("runner", () => {
  test("a completed run with no claim is an explicit clean result", async () => {
    const recorded = recordingAgent({ findings: [] })
    const result = await run({ agent: recorded.agent })
    expect(result.status).toBe("clean")
    expect(result.checked).toBe(true)
    expect(result.findings).toEqual([])
    expect(result.reason).toBe("")
    expect(recorded.requests).toHaveLength(1)
    expect(at(recorded.requests, 0).prompt).toContain(SEMANTIC_PROMPT_SECTIONS.output)
    expect(at(recorded.requests, 0).slice.files).toEqual(["src/engine.ts"])
  })

  test("a completed run returns schema-valid findings and drops invalid claims", async () => {
    const result = await run({
      agent: recordingAgent([claim(), claim({ claim: "no repro", repro: undefined })]).agent,
    })
    expect(result.status).toBe("findings")
    expect(result.checked).toBe(true)
    expect(result.findings).toHaveLength(1)
    expect(isAuditFinding(result.findings[0])).toBe(true)
    expect(at(result.findings, 0).detector).toBe("semantic")
    expect(at(result.findings, 0).confidence).toBe("hypothesis")
    expect(result.rejected).toHaveLength(1)
    expect(at(result.rejected, 0).problems.join(" | ")).toContain("repro")
  })

  test("unknown language is unchecked, never clean, and never calls the agent", async () => {
    const forbidden = forbiddenAgent()
    const result = await run({ language: "unknown", pack: undefined, agent: forbidden.agent })
    expect(result.status).toBe("unchecked")
    expect(result.checked).toBe(false)
    expect(result.reason).toBe("unknown-language")
    expect(result.findings).toEqual([])
    expect(forbidden.state.called).toBe(false)
  })

  test("a language-pack mismatch is unchecked and never calls the agent", async () => {
    const forbidden = forbiddenAgent()
    const result = await run({ language: "typescript", pack: pack({ language: "python" }), agent: forbidden.agent })
    expect(result.status).toBe("unchecked")
    expect(result.reason).toBe("language-pack-mismatch")
    expect(forbidden.state.called).toBe(false)
  })

  test("malformed agent output is unchecked, not clean", async () => {
    const result = await run({ agent: recordingAgent("not a findings payload").agent })
    expect(result.status).toBe("unchecked")
    expect(result.checked).toBe(false)
    expect(result.reason).toContain("invalid-agent-output")
  })

  test("a capped slice is announced in the prompt", async () => {
    const recorded = recordingAgent([])
    await run({ agent: recorded.agent, maxSymbols: 1 })
    expect(at(recorded.requests, 0).prompt).toContain("(bounded; the rest is omitted)")
  })

  test("a language without a pack is unchecked", async () => {
    const forbidden = forbiddenAgent()
    const result = await run({ language: "rust", pack: undefined, agent: forbidden.agent })
    expect(result.status).toBe("unchecked")
    expect(result.reason).toBe("unsupported-language")
    expect(forbidden.state.called).toBe(false)
  })

  test("a failed agent run is unchecked, not clean", async () => {
    const result = await run({
      agent: {
        async analyze() {
          throw new Error("provider unavailable")
        },
      },
    })
    expect(result.status).toBe("unchecked")
    expect(result.checked).toBe(false)
    expect(result.reason).toContain("agent-error")
  })
})

describe("coverage ledger", () => {
  test("lists checked and unchecked subsystems", async () => {
    const checked = await run({ agent: recordingAgent([]).agent })
    const unchecked = await run({
      subsystem: "legacy",
      language: "unknown",
      pack: undefined,
      agent: forbiddenAgent().agent,
    })
    const coverage = buildSemanticCoverage([unchecked, checked])
    expect(coverage.checked).toEqual(["src/core"])
    expect(coverage.unchecked).toEqual(["legacy"])
    expect(coverage.findings).toBe(0)

    const text = renderSemanticCoverage(coverage)
    expect(text).toContain("checked:")
    expect(text).toContain("src/core (typescript): clean")
    expect(text).toContain("unchecked:")
    expect(text).toContain("legacy (unknown): unknown-language")
  })
})
