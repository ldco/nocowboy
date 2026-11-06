import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  capabilityForExtension,
  classifyLanguageCoverage,
  isAuditScopePath,
  LANGUAGE_CAPABILITIES,
  listAuditSourceFiles,
  renderCapabilityMatrix,
} from "@/nocowboy/audit/capability"

const STRUCTURED = new Set(["ts", "tsx", "js", "jsx"])

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "audit-capability-"))
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path)
    mkdirSync(join(full, ".."), { recursive: true })
    writeFileSync(full, content)
  }
  return dir
}

describe("language capability matrix", () => {
  test("ts, py, go, rs and c are present", () => {
    for (const extension of ["ts", "py", "go", "rs", "c"]) {
      expect(capabilityForExtension(extension)).toBeDefined()
    }
  })

  test("calls are marked only for TS/JS/TSX", () => {
    const withCalls = LANGUAGE_CAPABILITIES.filter((entry) => entry.calls).map((entry) => entry.extension)
    expect(new Set(withCalls)).toEqual(STRUCTURED)
    for (const entry of LANGUAGE_CAPABILITIES) {
      expect(entry.confidence).toBe(entry.calls ? "exact" : "none")
      expect(entry.definitions).toBe(entry.calls)
    }
  })

  test("the matrix names the canonical language, not just the extension", () => {
    expect(capabilityForExtension("ts")?.language).toBe("typescript")
    expect(capabilityForExtension("py")?.language).toBe("python")
    expect(capabilityForExtension("rs")?.language).toBe("rust")
    expect(capabilityForExtension("c")?.language).toBe("c")
    // Importer extensions with no parser route stay honest about it.
    expect(capabilityForExtension("mjs")).toMatchObject({ parse: false, definitions: false, calls: false })
  })

  test("renders a stable table with the capability columns", () => {
    const text = renderCapabilityMatrix()
    const header = text.split("\n")[0]!
    expect(header).toContain("language")
    expect(header).toContain("parse")
    expect(header).toContain("definitions")
    expect(header).toContain("calls")
    expect(header).toContain("confidence")
  })
})

describe("unsupported-language coverage", () => {
  test("an unsupported-language file is an explicit coverage entry, never a silent skip", () => {
    const coverage = classifyLanguageCoverage(["src/app.ts", "main.rb", "notes.md"])
    expect(coverage.supported).toEqual(["src/app.ts"])
    expect(coverage.unsupported).toContainEqual({
      path: "main.rb",
      extension: "rb",
      language: "ruby",
      reason: "unsupported-language",
      parse: true,
    })
    expect(coverage.unsupported).toContainEqual({
      path: "notes.md",
      extension: "md",
      language: "markdown",
      reason: "unsupported-language",
      parse: true,
    })
  })

  test("a language with no parser route still gets an explicit entry", () => {
    const coverage = classifyLanguageCoverage(["script.mjs"])
    expect(coverage.supported).toEqual([])
    expect(coverage.unsupported[0]).toMatchObject({
      path: "script.mjs",
      language: "javascript",
      reason: "unsupported-language",
      parse: false,
    })
  })
})

describe("audit scope", () => {
  test("harness worktrees under .nocowboy are never scanned", () => {
    const root = project({
      "src/ok.ts": "export const ok = 1\n",
      ".nocowboy/worktrees/copy/src/evil.ts": "export const evil = 1\n",
      "packages/fixtures/sample.ts": "export const sample = 1\n",
      "packages/generated/types.gen.ts": "export type Generated = { value: string }\n",
    })

    const files = listAuditSourceFiles(root)
    expect(files).toContain("src/ok.ts")
    expect(files).not.toContain(".nocowboy/worktrees/copy/src/evil.ts")
    expect(files).not.toContain("packages/fixtures/sample.ts")
    expect(files).not.toContain("packages/generated/types.gen.ts")

    expect(isAuditScopePath("src/ok.ts")).toBe(true)
    expect(isAuditScopePath(".nocowboy/worktrees/copy/src/evil.ts")).toBe(false)
    expect(isAuditScopePath("packages/fixtures/sample.ts")).toBe(false)
    expect(isAuditScopePath("packages/generated/types.gen.ts")).toBe(false)
  })
})
