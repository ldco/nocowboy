import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { coreRegistry } from "../../../../src/nocowboy/audit/registry"
import { measureFunctions } from "../../../../src/nocowboy/audit/rules/structure-metrics"
import {
  STRUCTURE_LANGUAGE,
  STRUCTURE_RULE_IDS,
  STRUCTURE_RULE_VERSION,
} from "../../../../src/nocowboy/audit/rules/structure"
import { scanStructureProject } from "../../../../src/nocowboy/audit/rules/structure-project"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "audit-structure-functions-"))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

/** A function whose span is exactly `count` lines (header + body + close). */
function functionOfLines(name: string, count: number): string {
  const body = Array.from({ length: count - 3 }, (_, index) => `  const value${index} = ${index}`)
  return [`export function ${name}(): number {`, ...body, "  return 0", "}"].join("\n") + "\n"
}

const DEFAULT_FILE_LIMIT = { fileLines: 1000 }

describe("function-length boundary", () => {
  test("a function at the limit is flagged, one line shorter is not", async () => {
    const root = project({
      "src/long.ts": functionOfLines("long", 40),
      "src/fits.ts": functionOfLines("fits", 39),
    })
    const result = await scanStructureProject(root, {
      thresholds: { ...DEFAULT_FILE_LIMIT, functionLines: 40 },
    })
    const findings = result.findings.filter((finding) => finding.ruleId === STRUCTURE_RULE_IDS.functionLength)
    expect(findings).toHaveLength(1)
    expect(findings[0]!.message).toContain("`long`")
    expect(findings[0]!.path).toBe("src/long.ts")
    expect(findings[0]!.message).toContain("40 line(s)")
  })
})

describe("cyclomatic complexity", () => {
  const branchy = [
    "export function branchy(value: number): number {",
    "  if (value > 0 && value < 10) {",
    "    return 1",
    "  }",
    "  for (let index = 0; index < value; index++) {",
    "    if (index === 2) return 2",
    "  }",
    "  return value > 5 ? 3 : 4",
    "}",
    "",
  ].join("\n")

  test("decision points at the limit are flagged, one below are not", async () => {
    const root = project({ "src/branchy.ts": branchy })
    // if + && + for + if + ternary = 5 decisions, complexity 6.
    const atLimit = await scanStructureProject(root, {
      thresholds: { ...DEFAULT_FILE_LIMIT, functionLines: 1000, complexity: 6 },
    })
    const messages = atLimit.findings
      .filter((finding) => finding.ruleId === STRUCTURE_RULE_IDS.cyclomaticComplexity)
      .map((finding) => finding.message)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain("`branchy`")

    const below = await scanStructureProject(root, {
      thresholds: { ...DEFAULT_FILE_LIMIT, functionLines: 1000, complexity: 7 },
    })
    expect(below.findings).toEqual([])
  })

  test("a nested closure does not inflate the outer function", async () => {
    const root = project({
      "src/nested.ts": [
        "export function outer(value: number): number {",
        "  function inner(): number {",
        "    if (value > 1) return 1",
        "    if (value > 2) return 2",
        "    if (value > 3) return 3",
        "    return 0",
        "  }",
        "  void inner",
        "  return 0",
        "}",
        "",
      ].join("\n"),
    })
    const result = await scanStructureProject(root, {
      thresholds: { ...DEFAULT_FILE_LIMIT, functionLines: 1000, complexity: 3 },
    })
    const messages = result.findings
      .filter((finding) => finding.ruleId === STRUCTURE_RULE_IDS.cyclomaticComplexity)
      .map((finding) => finding.message)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain("`inner`")
    expect(messages[0]).not.toContain("`outer`")
  })

  test("methods and constructors are measured", async () => {
    const root = project({
      "src/klass.ts": [
        "export class Holder {",
        "  constructor(public value: number) {}",
        "  method(value: number): number {",
        "    if (value > 0) return 1",
        "    if (value < 0) return -1",
        "    return 0",
        "  }",
        "}",
        "",
      ].join("\n"),
    })
    const result = await scanStructureProject(root, {
      thresholds: { ...DEFAULT_FILE_LIMIT, functionLines: 1000, complexity: 3 },
    })
    const messages = result.findings
      .filter((finding) => finding.ruleId === STRUCTURE_RULE_IDS.cyclomaticComplexity)
      .map((finding) => finding.message)
    expect(messages.some((message) => message.includes("`method`"))).toBe(true)
  })
})

describe("stable identity", () => {
  test("two same-named methods collapse to one finding by stable id", async () => {
    const klass = (name: string) =>
      [
        `export class ${name} {`,
        "  run(): number {",
        ...Array.from({ length: 12 }, (_, index) => `    const value${index} = ${index}`),
        "    return 0",
        "  }",
        "}",
        "",
      ].join("\n")
    const root = project({ "src/twins.ts": klass("A") + "\n" + klass("B") })
    const result = await scanStructureProject(root, {
      thresholds: { ...DEFAULT_FILE_LIMIT, functionLines: 10 },
    })
    const findings = result.findings.filter((finding) => finding.ruleId === STRUCTURE_RULE_IDS.functionLength)
    expect(findings).toHaveLength(1)
    expect(findings[0]!.message).toContain("`run`")
  })
})

describe("measureFunctions", () => {
  test("maps a definition to its innermost span and counts decisions", () => {
    const tokens = [
      { type: "function_declaration", line: 1, endLine: 5, hasChildren: true },
      { type: "if_statement", line: 2, endLine: 3, hasChildren: true },
      { type: "call_expression", line: 2, endLine: 2, hasChildren: true },
      { type: "&&", line: 3, endLine: 3, hasChildren: false },
    ]
    const metrics = measureFunctions(tokens, [{ name: "work", kind: "function", line: 1 }])
    expect(metrics).toEqual([
      { name: "work", kind: "function", line: 1, endLine: 5, lines: 5, complexity: 3 },
    ])
  })

  test("a definition without a matching span is skipped, not guessed", () => {
    const tokens = [{ type: "function_declaration", line: 10, endLine: 12, hasChildren: true }]
    expect(measureFunctions(tokens, [{ name: "ghost", kind: "function", line: 1 }])).toEqual([])
  })
})

describe("registration", () => {
  test("all three structure rules are registered append-only under `any`", () => {
    const registry = coreRegistry()
    for (const id of Object.values(STRUCTURE_RULE_IDS)) {
      const rule = registry.get(STRUCTURE_LANGUAGE, id)
      expect(rule).toBeDefined()
      expect(rule?.detector).toBe("deterministic")
      expect(rule?.version).toBe(STRUCTURE_RULE_VERSION)
    }
  })
})
