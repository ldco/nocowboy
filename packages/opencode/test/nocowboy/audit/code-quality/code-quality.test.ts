import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { createFinding } from "../../../../src/nocowboy/audit/finding"
import {
  CLEAN_CORPUS,
  assertBlockingCoverage,
  buildPrecisionReport,
  scanCleanCorpus,
  scanCorpus,
} from "../../../../src/nocowboy/audit/precision"
import { coreRegistry } from "../../../../src/nocowboy/audit/registry"
import {
  CODE_QUALITY_CATEGORIES,
  CODE_QUALITY_RULE_IDS,
  REUSED_QUALITY_RULE_IDS,
  categoryForRule,
  findMagicNumbers,
  scanCodeQualityProject,
  scanCodeQualitySource,
  scanCodeQualitySources,
} from "../../../../src/nocowboy/audit/rules/code-quality"
import {
  buildCodeQualityReport,
  renderCodeQualitySection,
} from "../../../../src/nocowboy/audit/rules/code-quality-report"
import { STRUCTURE_RULE_IDS } from "../../../../src/nocowboy/audit/rules/structure"
import { runAuditWorkflow } from "../../../../src/nocowboy/audit/workflow"
import { SEMANTIC_PROMPT_SECTIONS, renderSemanticPrompt } from "../../../../src/nocowboy/audit/semantic/prompt"
import { buildSemanticSlice } from "../../../../src/nocowboy/audit/semantic/slice"
import { SEMANTIC_CODE_QUALITY_CLASSES } from "../../../../src/nocowboy/audit/semantic/code-quality"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "audit-code-quality-"))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

function sourceOfLines(count: number): string {
  return Array.from({ length: count }, (_, index) => `export const value${index} = ${index}`).join("\n") + "\n"
}

function rulesOf(path: string, source: string): string[] {
  return scanCodeQualitySource(path, source).map((finding) => finding.ruleId)
}

describe("category catalog", () => {
  test("every category names checks and corpus cases that exist", () => {
    const ids = new Set(CLEAN_CORPUS.map((entry) => entry.id))
    for (const category of CODE_QUALITY_CATEGORIES) {
      expect(category.checks.length).toBeGreaterThan(0)
      expect(category.corpus.length).toBeGreaterThan(0)
      for (const id of category.corpus) expect(ids.has(id)).toBe(true)
      for (const check of category.checks) {
        const sample = check.endsWith("/*") ? `${check.slice(0, -1)}example` : check
        expect(categoryForRule(sample)).toBe(category.id)
      }
    }
  })

  test("every reused rule belongs to one category only", () => {
    const mapped = CODE_QUALITY_CATEGORIES.flatMap((category) =>
      category.checks.filter((check) => !check.endsWith("/*")).map((check) => [check, category.id] as const),
    )
    const seen = new Set<string>()
    for (const [rule, category] of mapped) {
      expect(seen.has(rule)).toBe(false)
      seen.add(rule)
      expect(categoryForRule(rule)).toBe(category)
    }
  })
})

describe("structure", () => {
  test("a 200-line file is a god file and a 3-line file is not", () => {
    const result = scanCodeQualitySources([
      { path: "src/god.ts", source: sourceOfLines(200) },
      { path: "src/small.ts", source: "export const value = 1\n" },
    ])
    expect(result.findings.map((finding) => finding.ruleId)).toEqual([STRUCTURE_RULE_IDS.fileLength])
    expect(result.findings[0]!.path).toBe("src/god.ts")
  })

  test("a long function is detected from the structured AST", async () => {
    const body = Array.from({ length: 82 }, (_, index) => `  const value${index} = ${index}`).join("\n")
    const root = project({
      "src/long.ts": `export function long(): number {\n${body}\n  return 0\n}\n`,
    })
    const result = await scanCodeQualityProject(root)
    const ruleIds = result.findings.map((finding) => finding.ruleId)
    expect(ruleIds).toContain(STRUCTURE_RULE_IDS.functionLength)
  })

  test("duplication is a structure check, not a reimplementation", () => {
    expect(categoryForRule("duplication/normalized-ast")).toBe("structure")
  })
})

describe("reliability", () => {
  test("an empty catch without an explanation is reported", () => {
    expect(rulesOf("src/read.ts", "export function f() { try { work() } catch {} }\n")).toContain(
      REUSED_QUALITY_RULE_IDS.emptyCatch,
    )
  })

  test("an explained empty catch is clean", () => {
    expect(rulesOf("src/read.ts", "export function f() { try { work() } catch { /* absence is expected */ } }\n")).not.toContain(
      REUSED_QUALITY_RULE_IDS.emptyCatch,
    )
  })

  test("a timer handle that is never cleared is a resource leak", () => {
    expect(
      rulesOf("src/timer.ts", "export function start(): void {\n  setInterval(() => tick(), 1000)\n}\n"),
    ).toContain(REUSED_QUALITY_RULE_IDS.timerWithoutClear)
  })
})

describe("types and contracts", () => {
  test("`as any` is reported", () => {
    expect(rulesOf("src/read.ts", "export function read(value: unknown): string {\n  return value as any\n}\n")).toContain(
      REUSED_QUALITY_RULE_IDS.asAny,
    )
  })

  test("a non-null assertion is reported", () => {
    expect(rulesOf("src/read.ts", "export function read(value: string | null): string {\n  return value!\n}\n")).toContain(
      REUSED_QUALITY_RULE_IDS.nonNullAssertion,
    )
  })
})

describe("tests", () => {
  test("a sleep in a test is flaky by construction", () => {
    expect(
      rulesOf("src/job.test.ts", "test(\"eventually\", async () => {\n  await Bun.sleep(50)\n})\n"),
    ).toContain(CODE_QUALITY_RULE_IDS.flakyTest)
  })

  test("a sleep outside a test is not a flaky test", () => {
    expect(rulesOf("src/job.ts", "await Bun.sleep(50)\n")).not.toContain(CODE_QUALITY_RULE_IDS.flakyTest)
  })

  test("a deterministic test is clean", () => {
    expect(rulesOf("src/add.test.ts", "test(\"adds\", () => {\n  expect(add(1, 2)).toBe(3)\n})\n")).not.toContain(
      CODE_QUALITY_RULE_IDS.flakyTest,
    )
  })
})

describe("documentation", () => {
  test("a stale TODO comment is reported", () => {
    expect(rulesOf("src/read.ts", "// TODO: replace the stub\nexport const value = 1\n")).toContain(
      CODE_QUALITY_RULE_IDS.staleTodo,
    )
  })

  test("the word TODO inside a string literal is not a stale comment", () => {
    expect(rulesOf("src/read.ts", "export const text = \"TODO: not a comment\"\n")).not.toContain(
      CODE_QUALITY_RULE_IDS.staleTodo,
    )
  })
})

describe("cleanliness", () => {
  test("a numeric literal in a comparison is a magic number", () => {
    expect(findMagicNumbers("src/retry.ts", "export function f(count: number): boolean {\n  return count > 100\n}\n")).toEqual([
      { line: 2, value: 100 },
    ])
  })

  test("a named constant is not a magic number", () => {
    expect(
      findMagicNumbers("src/retry.ts", "const MAX_RETRIES = 100\nexport function f(count: number): boolean {\n  return count > MAX_RETRIES\n}\n"),
    ).toEqual([])
  })
})

describe("unsupported languages", () => {
  test("a language without a pack is reported unchecked, never clean", () => {
    const result = scanCodeQualitySources([
      { path: "src/Main.java", source: "class Main {\n    int add(int a, int b) { return a + b; }\n}\n" },
      { path: "src/a.ts", source: "export const value = 1\n" },
    ])
    expect(result.findings).toEqual([])
    expect(result.unchecked).toEqual([{ language: "java", files: 1, reason: "unsupported-language" }])
  })
})

describe("report section", () => {
  test("aggregates findings per category and renders unchecked languages", () => {
    const finding = createFinding({
      language: "typescript",
      ruleId: REUSED_QUALITY_RULE_IDS.emptyCatch,
      ruleVersion: "1.0.0",
      severity: "error",
      confidence: "confirmed",
      detector: "deterministic",
      path: "src/read.ts",
      line: 3,
      symbol: "empty-catch:3",
      evidence: ["src/read.ts:3 catch block is empty"],
      repro: "bun scripts/audit-full-report.ts",
      message: "catch block is empty and has no explanation",
    })
    const report = buildCodeQualityReport([finding], {
      unchecked: [{ language: "rust", files: 2, reason: "unsupported-language" }],
    })
    expect(report.findings).toBe(1)
    expect(report.categories.find((category) => category.id === "reliability")?.findings).toBe(1)
    const text = renderCodeQualitySection(report).join("\n")
    expect(text).toContain("## Code quality")
    expect(text).toContain("| `reliability` |")
    expect(text).toContain("`rust` — 2 file(s): unsupported-language")
  })

  test("a missing run is stated, not omitted", () => {
    expect(renderCodeQualitySection(undefined).join("\n")).toContain("Not run")
  })
})

describe("precision corpus", () => {
  test("every code-quality case confirms its declared rule and clean cases stay clean", async () => {
    const cases = CLEAN_CORPUS.filter((entry) => entry.kind === "quality")
    const scan = await scanCorpus(cases)
    for (const entry of cases) {
      const hits = scan.findings.filter((finding) => finding.caseId === entry.id)
      if (entry.verdict === "clean") expect(hits).toEqual([])
      else {
        expect(entry.expectedRules?.length ?? 0).toBeGreaterThan(0)
        for (const rule of entry.expectedRules ?? []) {
          expect(hits.map((hit) => hit.finding.ruleId)).toContain(rule)
        }
      }
    }
  })

  test("the new blocking rules are proven at zero false positives", async () => {
    const registry = coreRegistry()
    expect(registry.get("typescript", REUSED_QUALITY_RULE_IDS.emptyCatch)?.blocking).toBe(true)
    expect(registry.get("typescript", CODE_QUALITY_RULE_IDS.flakyTest)?.blocking).toBe(true)
    const scan = await scanCleanCorpus()
    expect(() => assertBlockingCoverage(registry, scan)).not.toThrow()
    expect(buildPrecisionReport(scan).false).toBe(0)
  })
})

describe("semantic focus", () => {
  test("the semantic prompt carries the code-quality classes", () => {
    const slice = buildSemanticSlice({
      subsystem: "workers",
      language: "python",
      files: ["workers/job.py"],
      graph: { nodes: [], edges: [], source: "memory", generatedAt: 0 },
    })
    const prompt = renderSemanticPrompt({
      language: "python",
      pack: { language: "python", title: "Python", idioms: [] },
      slice,
    })
    expect(prompt).toContain(SEMANTIC_PROMPT_SECTIONS.codeQuality)
    for (const entry of SEMANTIC_CODE_QUALITY_CLASSES) expect(prompt).toContain(`\`${entry.id}\``)
  })
})

describe("workflow integration", () => {
  test("a full run with codeQuality enabled exposes the report and its unchecked languages", async () => {
    const root = project({
      "src/god.ts": sourceOfLines(200),
      "src/Main.java": "class Main {\n    int add(int a, int b) { return a + b; }\n}\n",
    })
    const workflow = await runAuditWorkflow({
      root,
      mode: "full",
      files: ["src/god.ts", "src/Main.java"],
      includeGraph: false,
      includeLanguagePacks: false,
      seenPath: null,
      precision: false,
      codeQuality: true,
    })
    expect(workflow.codeQuality).toBeDefined()
    expect(workflow.codeQuality?.unchecked).toContainEqual({
      language: "java",
      files: 1,
      reason: "unsupported-language",
    })
    expect(workflow.codeQuality?.categories.some((category) => category.findings > 0)).toBe(true)
  })
})
