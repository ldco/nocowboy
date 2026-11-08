import { describe, expect, test } from "bun:test"
import type { GraphSnapshot } from "../../../../src/nocowboy/knowledge-graph/provider"
import type { LanguagePack } from "../../../../src/nocowboy/audit/languages/types"
import { buildAuditContext } from "../../../../src/nocowboy/audit/context/build"
import { createMapSourceReader } from "../../../../src/nocowboy/audit/context/reader"
import { renderAuditContext } from "../../../../src/nocowboy/audit/context/render"
import { redactSecrets } from "../../../../src/nocowboy/audit/context/secrets"
import { classifyFileBoundary, detectStackPackBoundaries } from "../../../../src/nocowboy/audit/context/stackpack"
import { renderSemanticPrompt } from "../../../../src/nocowboy/audit/semantic/prompt"
import { buildSemanticSlice } from "../../../../src/nocowboy/audit/semantic/slice"

// Built at runtime so the test source holds no credential literal while the
// redactor still sees a realistically shaped token.
const SECRET = ["sk", "live", "abcdef0123456789abcdef"].join("_")
const PROVIDER_TOKEN = ["sk", "proj", "abcdefghijklmnop"].join("-")
const PEM_BEGIN = ["-----BEGIN", "RSA", "PRIVATE", "KEY-----"].join(" ")
const PEM_END = ["-----END", "RSA", "PRIVATE", "KEY-----"].join(" ")
const OUTSIDE = "OUTSIDE_ZONE_SENTINEL"
const DEPENDENCY = "DEPENDENCY_SENTINEL"

function project(): Record<string, string> {
  return {
    "package.json": '{"private":true,"dependencies":{"next":"14.0.0"}}',
    "src/engine.ts": [
      'import { helper } from "./other"',
      `const apiKey = "${SECRET}"`,
      "",
      "export function check(value: number) {",
      "  return value > 0",
      "}",
      "",
      "export function run(value: number) {",
      "  return check(value) ? helper(value) : 0",
      "}",
      "",
    ].join("\n"),
    "src/other.ts": ["export function helper(value: number) {", "  return value * 2", "}", ""].join("\n"),
    "src/outside/leak.ts": `export const LEAK = "${OUTSIDE}"\n`,
    "src/binary.ts": "\u0000\u0001binary-payload",
    "test/engine.test.ts": ['import { run } from "../src/engine"', 'test("engine", () => run(1))', ""].join("\n"),
    "docs/audit-context-engine.md": "# Context engine\n\nThe semantic pass reads bounded source.\n",
    "node_modules/dependency/index.ts": `export const DEP = "${DEPENDENCY}"\n`,
  }
}

function graph(): GraphSnapshot {
  return {
    source: "ast",
    generatedAt: 0,
    nodes: [
      { id: "src/engine.ts", kind: "file", path: "src/engine.ts" },
      { id: "src/engine.ts#run", kind: "symbol", path: "src/engine.ts", name: "run" },
      { id: "src/engine.ts#check", kind: "symbol", path: "src/engine.ts", name: "check" },
      { id: "src/other.ts", kind: "file", path: "src/other.ts" },
      { id: "src/other.ts#helper", kind: "symbol", path: "src/other.ts", name: "helper" },
      { id: "src/outside/leak.ts", kind: "file", path: "src/outside/leak.ts" },
    ],
    edges: [
      { from: "src/engine.ts#run", to: "src/engine.ts#check", kind: "call", confidence: "exact" },
      { from: "src/engine.ts#run", to: "src/other.ts#helper", kind: "call", confidence: "heuristic" },
      { from: "src/other.ts#helper", to: "src/outside/leak.ts#LEAK", kind: "call", confidence: "heuristic" },
      { from: "src/engine.ts", to: "src/other.ts", kind: "import", confidence: "exact" },
    ],
  }
}

const PACK: LanguagePack = {
  language: "typescript",
  title: "TypeScript",
  detection: { extensions: ["ts"], manifests: ["package.json"] },
  parser: { parse: true, definitions: true, calls: true, confidence: "exact" },
  rules: [],
  security: [],
  idioms: [],
  testConventions: [],
  source: "test",
  version: "1.0.0",
}

function bundle(overrides: Partial<Parameters<typeof buildAuditContext>[0]> = {}) {
  return buildAuditContext({
    subsystem: "audit-context-engine",
    language: "typescript",
    zone: ["src/engine.ts", "src/other.ts"],
    changed: ["src/engine.ts"],
    graph: graph(),
    reader: createMapSourceReader(project()),
    ...overrides,
  })
}

function snippetText(result: ReturnType<typeof bundle>): string {
  return result.snippets.map((snippet) => snippet.lines.join("\n")).join("\n")
}

describe("audit context — AC1 real code and call chains", () => {
  test("a changed zone yields real source lines and a resolved call chain", () => {
    const result = bundle()
    const changed = result.snippets.find((snippet) => snippet.path === "src/engine.ts")
    expect(changed?.reason).toBe("changed")
    expect(changed?.lines.join("\n")).toContain("return value > 0")
    expect(result.callChains.some((chain) => chain.nodes.join(" -> ") === "src/engine.ts#run -> src/engine.ts#check")).toBe(true)
    expect(result.callChains.some((chain) => chain.nodes.includes("src/engine.ts#run") && chain.nodes.includes("src/other.ts#helper"))).toBe(true)

    const slice = buildSemanticSlice({
      subsystem: "audit-context-engine",
      language: "typescript",
      files: ["src/engine.ts", "src/other.ts"],
      graph: graph(),
      context: result,
    })
    const prompt = renderSemanticPrompt({ language: "typescript", pack: PACK, slice })
    expect(prompt).toContain("return value > 0")
    expect(prompt).toContain("src/engine.ts#run")
    expect(prompt).toContain("src/engine.ts#check")
    expect(prompt).toContain("## Source context")
    expect(prompt).toContain("Context hash: `sha256:")
  })

  test("a call target outside the zone contributes no source, only an id is unreachable", () => {
    const result = bundle()
    expect(snippetText(result)).not.toContain(OUTSIDE)
    expect(result.zoneFiles).toEqual(["src/engine.ts", "src/other.ts"])
    expect(result.snippets.every((snippet) => result.zoneFiles.includes(snippet.path) || snippet.reason !== "changed")).toBe(true)
    expect(result.callChains.every((chain) => chain.nodes.every((node) => !node.startsWith("src/outside/")))).toBe(true)
  })

  test("one-hop neighbours are selected after the changed file", () => {
    const result = bundle()
    const reasons = result.snippets.map((snippet) => `${snippet.reason}:${snippet.path}`)
    expect(reasons.indexOf("changed:src/engine.ts")).toBeLessThan(reasons.indexOf("hop:src/other.ts"))
    const hop = result.snippets.find((snippet) => snippet.path === "src/other.ts")
    expect(hop?.lines.join("\n")).toContain("export function helper")
  })

  test("diff hunks are included for zone paths only and redacted", () => {
    const result = bundle({
      diff: [
        { path: "src/outside/leak.ts", text: `+${OUTSIDE}` },
        { path: "src/engine.ts", text: `+const token = "${SECRET}"` },
      ],
    })
    expect(result.diffs.map((diff) => diff.path)).toEqual(["src/engine.ts"])
    const rendered = renderAuditContext(result)
    expect(rendered).toContain("### diff `src/engine.ts`")
    expect(rendered).not.toContain(OUTSIDE)
    expect(rendered).not.toContain(SECRET)
  })

  test("related tests, docs and config are selected deterministically", () => {
    const result = bundle()
    expect(result.tests).toContain("test/engine.test.ts")
    expect(result.docs).toContain("docs/audit-context-engine.md")
    expect(result.config).toContain("package.json")
  })
})

describe("audit context — AC2 budget and explicit truncation", () => {
  test("the budget is enforced and truncation is named", () => {
    const result = bundle({ budget: { maxBytes: 1200, maxSnippets: 10, maxLinesPerSnippet: 120 } })
    expect(result.budget.truncated).toBe(true)
    expect(result.budget.usedBytes).toBeLessThanOrEqual(1200)
    expect(result.snippets.length).toBeLessThanOrEqual(10)
    expect(result.budget.dropped.length > 0 || result.snippets.some((snippet) => snippet.reason !== "changed" && snippet.truncated)).toBe(true)
    const rendered = renderAuditContext(result)
    expect(rendered).toContain("[context truncated:")
    expect(rendered).toContain("truncated")

    const slice = buildSemanticSlice({
      subsystem: "audit-context-engine",
      language: "typescript",
      files: ["src/engine.ts", "src/other.ts"],
      graph: graph(),
      context: result,
    })
    expect(slice.stats.truncated).toBe(true)
    expect(renderSemanticPrompt({ language: "typescript", pack: PACK, slice })).toContain("[context truncated:")
  })

  test("a generous budget is complete and says so", () => {
    const result = bundle()
    expect(result.budget.truncated).toBe(false)
    expect(renderAuditContext(result)).toContain("— complete.")
  })
})

describe("audit context — AC3 secret redaction", () => {
  test("a secret-looking value never reaches the snippet or the prompt", () => {
    const result = bundle()
    expect(snippetText(result)).not.toContain(SECRET)
    expect(snippetText(result)).toContain("[REDACTED:api-key]")

    const slice = buildSemanticSlice({
      subsystem: "audit-context-engine",
      language: "typescript",
      files: ["src/engine.ts", "src/other.ts"],
      graph: graph(),
      context: result,
    })
    const prompt = renderSemanticPrompt({ language: "typescript", pack: PACK, slice })
    expect(prompt).not.toContain(SECRET)
    expect(prompt).toContain("[REDACTED:")
  })

  test("redaction covers tokens, private keys and env assignments", () => {
    const input = [
      `const apiKey = "${SECRET}"`,
      PEM_BEGIN,
      "MIIEowIBAAKCAQEA",
      PEM_END,
      `OPENAI_API_KEY=${PROVIDER_TOKEN}`,
      "MONKEY=banana",
    ].join("\n")
    const result = redactSecrets(input)
    expect(result.text).not.toContain(SECRET)
    expect(result.text).not.toContain("MIIEowIBAAKCAQEA")
    expect(result.text).not.toContain(PROVIDER_TOKEN)
    expect(result.text).toContain("MONKEY=banana")
    expect(result.redactions).toBeGreaterThanOrEqual(5)
  })
})

describe("audit context — AC4 zone boundary", () => {
  test("unrelated source outside the zone and dependencies contribute no content", () => {
    const result = bundle({ zone: ["src/engine.ts", "src/other.ts"], changed: ["src/engine.ts", "src/outside/leak.ts"] })
    const rendered = renderAuditContext(result)
    expect(rendered).not.toContain(OUTSIDE)
    expect(rendered).not.toContain(DEPENDENCY)
    expect(result.zoneFiles).not.toContain("src/outside/leak.ts")
    expect(result.snippets.some((snippet) => snippet.path === "src/outside/leak.ts")).toBe(false)
  })

  test("a binary file contributes no snippet", () => {
    const result = bundle({ zone: ["src/engine.ts", "src/binary.ts"], changed: ["src/engine.ts", "src/binary.ts"] })
    expect(result.snippets.some((snippet) => snippet.path === "src/binary.ts")).toBe(false)
    expect(result.unreadable).toContain("src/binary.ts")
    expect(renderAuditContext(result)).toContain("### Unreadable files")
  })
})

describe("audit context — determinism and framework boundaries", () => {
  test("the same input produces the same hash and different content a different one", () => {
    expect(bundle().hash).toBe(bundle().hash)
    const changed = project()
    changed["src/engine.ts"] = `${changed["src/engine.ts"]}\n// changed\n`
    expect(bundle({ reader: createMapSourceReader(changed) }).hash).not.toBe(bundle().hash)
  })

  test("stack boundaries come from detection, not a guess", () => {
    const reader = createMapSourceReader(project())
    const boundaries = detectStackPackBoundaries(reader)
    const next = boundaries.find((boundary) => boundary.stack === "nextjs")
    expect(next?.known).toBe(true)
    expect(classifyFileBoundary("app/dashboard/page.tsx", boundaries)).toBe("server")
    expect(classifyFileBoundary("src/engine.ts", boundaries)).toBe("shared")

    const unknown = detectStackPackBoundaries(createMapSourceReader({ "package.json": '{"dependencies":{"left-pad":"1"}}' }))
    expect(unknown).toEqual([])
    expect(classifyFileBoundary("src/engine.ts", unknown)).toBe("unknown")
  })

  test("a stack without boundary rules stays explicitly unknown", () => {
    const boundaries = detectStackPackBoundaries(
      createMapSourceReader({ "pyproject.toml": "[project]\nname='x'\n" }),
    )
    const python = boundaries.find((boundary) => boundary.stack === "python")
    expect(python?.known).toBe(false)
    expect(classifyFileBoundary("app/main.py", boundaries)).toBe("unknown")
  })
})
