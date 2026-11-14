import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { AUDIT_BASELINES, compareFindings, createBaseline } from "../../../../src/nocowboy/audit/baseline"
import { runBaselineCommand, type BaselineIO } from "../../../../src/nocowboy/audit/baseline-command"
import {
  countLines,
  gradeOvershoot,
  normalizeThresholds,
  StructureAuditError,
  STRUCTURE_RULE_IDS,
} from "../../../../src/nocowboy/audit/rules/structure"
import { scanStructureFiles } from "../../../../src/nocowboy/audit/rules/structure-scan"
import { scanStructureProject } from "../../../../src/nocowboy/audit/rules/structure-project"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "audit-structure-"))
  roots.push(root)
  return root
}

function project(files: Record<string, string>): string {
  const root = tempRoot()
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

/** `count` physical lines, each ending with a newline. */
function sourceOfLines(count: number): string {
  return Array.from({ length: count }, (_, index) => `const value${index} = ${index}`).join("\n") + "\n"
}

function fileFindings(result: ReturnType<typeof scanStructureFiles>) {
  return result.findings.filter((finding) => finding.ruleId === STRUCTURE_RULE_IDS.fileLength)
}

describe("file-length boundary", () => {
  test("a 200-line file is flagged and a 199-line file is not", () => {
    const result = scanStructureFiles([
      { path: "src/big.ts", source: sourceOfLines(200) },
      { path: "src/fits.ts", source: sourceOfLines(199) },
    ])
    const findings = fileFindings(result)
    expect(findings).toHaveLength(1)
    expect(findings[0]!.path).toBe("src/big.ts")
    expect(findings[0]!.line).toBe(1)
    expect(findings[0]!.severity).toBe("info")
    expect(findings[0]!.confidence).toBe("confirmed")
    expect(findings[0]!.message).toContain("200 line(s)")
    expect(findings[0]!.evidence.join("\n")).toContain("over by 0 line(s)")
  })

  test("the threshold is configurable", () => {
    const result = scanStructureFiles(
      [
        { path: "src/ten.ts", source: sourceOfLines(10) },
        { path: "src/nine.ts", source: sourceOfLines(9) },
      ],
      { thresholds: { fileLines: 10 } },
    )
    expect(fileFindings(result).map((finding) => finding.path)).toEqual(["src/ten.ts"])
  })
})

describe("severity is graded by overshoot", () => {
  test("info at the limit, warning at 1.5×, error at 2×", () => {
    expect(gradeOvershoot(200, 200)).toBe("info")
    expect(gradeOvershoot(299, 200)).toBe("info")
    expect(gradeOvershoot(300, 200)).toBe("warning")
    expect(gradeOvershoot(399, 200)).toBe("warning")
    expect(gradeOvershoot(400, 200)).toBe("error")

    const result = scanStructureFiles([
      { path: "src/warn.ts", source: sourceOfLines(300) },
      { path: "src/error.ts", source: sourceOfLines(400) },
    ])
    const byPath = new Map(fileFindings(result).map((finding) => [finding.path, finding.severity]))
    expect(byPath.get("src/warn.ts")).toBe("warning")
    expect(byPath.get("src/error.ts")).toBe("error")
  })
})

describe("clean tree and top files", () => {
  test("small files produce no finding and top files are sorted by size", async () => {
    const root = project({
      "src/small.ts": "export const value = 1\n",
      "src/medium.ts": sourceOfLines(120),
      "src/large.ts": sourceOfLines(220),
    })
    const result = await scanStructureProject(root, { topFiles: 2 })

    expect(result.findings.map((finding) => finding.path)).toEqual(["src/large.ts"])
    expect(result.topFiles).toEqual([
      { path: "src/large.ts", lines: 220, overThreshold: true },
      { path: "src/medium.ts", lines: 120, overThreshold: false },
    ])
    expect(result.stats.files).toBe(3)
  })

  test("a fully clean tree has zero findings", async () => {
    const root = project({
      "src/a.ts": "export const a = 1\n",
      "src/b.py": "value = 1\n",
    })
    const result = await scanStructureProject(root)
    expect(result.findings).toEqual([])
    expect(result.stats.structuredFiles).toBe(1)
  })
})

describe("baseline support", () => {
  test("accepted legacy files are not new on the second run", () => {
    const files = [{ path: "src/legacy.ts", source: sourceOfLines(250) }]
    const baseline = createBaseline(scanStructureFiles(files).findings)
    const comparison = compareFindings(scanStructureFiles(files).findings, baseline)
    expect(comparison.newFindings).toEqual([])
    expect(comparison.legacyFindings).toHaveLength(1)
    expect(comparison.ok).toBe(true)
  })

  test("a new oversized file is a new finding above the baseline", () => {
    const baseline = createBaseline(scanStructureFiles([{ path: "src/legacy.ts", source: sourceOfLines(250) }]).findings)
    const comparison = compareFindings(
      scanStructureFiles([
        { path: "src/legacy.ts", source: sourceOfLines(250) },
        { path: "src/new.ts", source: sourceOfLines(210) },
      ]).findings,
      baseline,
    )
    expect(comparison.newFindings.map((finding) => finding.path)).toEqual(["src/new.ts"])
    expect(comparison.ok).toBe(false)
  })

  test("the structure family is registered with the baseline command", async () => {
    expect(AUDIT_BASELINES.structure).toBe("scripts/audit-structure-baseline.json")
    const out: string[] = []
    const io: BaselineIO = { out: (text) => out.push(text), err: () => {} }
    const code = await runBaselineCommand({ root: tempRoot(), kinds: ["structure"], check: true }, io)
    expect(code).toBe(0)
    expect(out.join("\n")).toContain("audit baseline structure: 0 scanned")
  })
})

describe("limits and line counting", () => {
  test("countLines ignores a single trailing newline and handles empty input", () => {
    expect(countLines("")).toBe(0)
    expect(countLines("\n")).toBe(1)
    expect(countLines("a")).toBe(1)
    expect(countLines("a\n")).toBe(1)
    expect(countLines("a\nb")).toBe(2)
    expect(countLines("a\nb\n")).toBe(2)
  })

  test("invalid thresholds and topFiles fail loudly", () => {
    expect(() => normalizeThresholds({ fileLines: 0 })).toThrow(StructureAuditError)
    expect(() => normalizeThresholds({ functionLines: 1.5 })).toThrow("positive integer")
    expect(() => scanStructureFiles([], { topFiles: 0 })).toThrow("topFiles")
  })

  test("a non-structured language still gets the file rule, no invented function metrics", () => {
    const result = scanStructureFiles([{ path: "src/main.py", source: sourceOfLines(210) }])
    expect(result.findings.map((finding) => finding.ruleId)).toEqual([STRUCTURE_RULE_IDS.fileLength])
    expect(result.stats.structuredFiles).toBe(0)
  })
})
