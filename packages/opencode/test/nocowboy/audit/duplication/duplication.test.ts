import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseTokensForFile } from "@nocowboy/indexing"
import { isAuditFinding } from "../../../../src/nocowboy/audit/finding"
import { coreRegistry } from "../../../../src/nocowboy/audit/registry"
import {
  DEFAULT_EXCLUDE_PATTERNS,
  DEFAULT_TOKEN_THRESHOLD,
  DUPLICATION_RULE,
  DuplicationRuleError,
  detectDuplication,
  isExcludedPath,
  normalizeAstTokens,
} from "../../../../src/nocowboy/audit/rules/duplication"

const fixtures = join(import.meta.dir, "fixtures")
const repositoryRoot = resolve(import.meta.dir, "../../../../../..")

async function normalizedTypes(path: string): Promise<string[]> {
  return normalizeAstTokens(await parseTokensForFile(path)).map((token) => token.type)
}

describe("normalized AST", () => {
  test("renaming identifiers keeps the normalized token stream identical (critical)", async () => {
    const original = await normalizedTypes(join(fixtures, "renamed", "a.ts"))
    const renamed = await normalizedTypes(join(fixtures, "renamed", "b.ts"))
    expect(renamed).toEqual(original)
    expect(original).toContain("$identifier")
  })

  test("literals normalize to one placeholder, so different constants compare equal", async () => {
    const first = await normalizedTypes(join(fixtures, "literals", "a.ts"))
    const second = await normalizedTypes(join(fixtures, "literals", "b.ts"))
    expect(second).toEqual(first)
    expect(first).toContain("$literal")
  })

  test("structure is preserved: a different operator is not normalized away", async () => {
    const sum = await normalizedTypes(join(fixtures, "structure", "a.ts"))
    const product = await normalizedTypes(join(fixtures, "structure", "b.ts"))
    expect(product).not.toEqual(sum)
  })
})

describe("duplicate detection", () => {
  test("catches copy-paste with renamed identifiers above the threshold (critical)", async () => {
    const report = await detectDuplication({
      root: join(fixtures, "renamed"),
      threshold: 20,
      exclude: [],
    })
    expect(report.pairs).toHaveLength(1)
    const pair = report.pairs[0]!
    expect(pair.a.path).toBe("a.ts")
    expect(pair.b.path).toBe("b.ts")
    expect(pair.tokens).toBeGreaterThanOrEqual(20)
    expect(pair.lines).toBeGreaterThan(5)
  })

  test("two blocks with different literals are still duplicates", async () => {
    const report = await detectDuplication({
      root: join(fixtures, "literals"),
      threshold: 15,
      exclude: [],
    })
    expect(report.pairs).toHaveLength(1)
    expect(report.pairs[0]!.a.path).toBe("a.ts")
    expect(report.pairs[0]!.b.path).toBe("b.ts")
  })

  test("threshold is configurable and nothing fires below it", async () => {
    const root = join(fixtures, "short")
    const blockLength = (await normalizedTypes(join(root, "a.ts"))).length

    const below = await detectDuplication({ root, threshold: blockLength + 1, exclude: [] })
    expect(below.pairs).toEqual([])

    const above = await detectDuplication({ root, threshold: Math.max(2, blockLength - 2), exclude: [] })
    expect(above.pairs).toHaveLength(1)
    expect(above.pairs[0]!.tokens).toBe(blockLength)
  })

  test("rejects an unusable threshold", async () => {
    await expect(detectDuplication({ root: join(fixtures, "short"), threshold: 1 })).rejects.toBeInstanceOf(
      DuplicationRuleError,
    )
  })

  test("the report carries both file:line anchors and the block size", async () => {
    const report = await detectDuplication({
      root: join(fixtures, "renamed"),
      threshold: 20,
      exclude: [],
    })
    const pair = report.pairs[0]!
    const finding = report.findings[0]!

    expect(report.findings).toHaveLength(report.pairs.length)
    expect(report.findings.every(isAuditFinding)).toBe(true)
    expect(finding.path).toBe(pair.a.path)
    expect(finding.line).toBe(pair.a.line)
    expect(pair.b.line).toBeGreaterThan(1)
    expect(finding.evidence).toContain(`${pair.a.path}:${pair.a.line}-${pair.a.endLine} (${pair.tokens} tokens)`)
    expect(finding.evidence).toContain(`${pair.b.path}:${pair.b.line}-${pair.b.endLine} (${pair.tokens} tokens)`)
    expect(finding.message).toContain(`${pair.a.path}:${pair.a.line}`)
    expect(finding.message).toContain(`${pair.b.path}:${pair.b.line}`)
    expect(finding.message).toContain(`${pair.tokens} tokens`)
    expect(finding.message).toContain(`${pair.lines} lines`)
  })
})

describe("path exclusions", () => {
  test("generated paths are excluded by default and configurable away", async () => {
    const root = join(fixtures, "excluded")

    const withDefaults = await detectDuplication({ root, threshold: 10 })
    expect(withDefaults.pairs).toEqual([])
    expect(withDefaults.excludedFiles).toBe(1)
    expect(withDefaults.scannedFiles).toBe(1)

    const everything = await detectDuplication({ root, threshold: 10, exclude: [] })
    expect(everything.pairs).toHaveLength(1)
    expect(everything.scannedFiles).toBe(2)
  })

  test("harness worktree checkouts are excluded by default (critical)", async () => {
    // A trunk carries `.nocowboy/worktrees/<id>`: one full repository checkout per
    // in-flight task. Scanning them multiplies every source file and aborts the
    // tree-sitter parser, so the default audit must skip them.
    const root = mkdtempSync(join(tmpdir(), "duplication-worktrees-"))
    try {
      const source = readFileSync(join(fixtures, "renamed", "a.ts"), "utf8")
      await Bun.write(join(root, "src", "x.ts"), source)
      await Bun.write(join(root, ".nocowboy", "worktrees", "a", "src", "x.ts"), source)

      expect(
        isExcludedPath(".nocowboy/worktrees/a/src/x.ts", DEFAULT_EXCLUDE_PATTERNS),
      ).toBe(true)

      const withDefaults = await detectDuplication({ root, threshold: 20 })
      expect(withDefaults.pairs).toEqual([])
      expect(withDefaults.scannedFiles).toBe(1)
      expect(withDefaults.excludedFiles).toBe(1)

      const everything = await detectDuplication({ root, threshold: 20, exclude: [] })
      expect(everything.scannedFiles).toBe(2)
      expect(everything.pairs).toHaveLength(1)
      expect(everything.pairs[0]!.a.path).toBe(".nocowboy/worktrees/a/src/x.ts")
      expect(everything.pairs[0]!.b.path).toBe("src/x.ts")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("glob matching covers nested generated and fixture directories", () => {
    expect(isExcludedPath("src/generated/model.ts", ["**/generated/**"])).toBe(true)
    expect(isExcludedPath("packages/a/test/fixtures/x.ts", ["**/fixtures/**"])).toBe(true)
    expect(isExcludedPath("src/model.generated.ts", ["**/*.generated.*"])).toBe(true)
    expect(isExcludedPath("src/model.ts", ["**/generated/**"])).toBe(false)
  })
})

describe("rule registry", () => {
  test("the duplication rule is part of the core catalog", () => {
    expect(coreRegistry().get("typescript", DUPLICATION_RULE.id)).toEqual({ ...DUPLICATION_RULE })
  })
})

describe("repository performance", () => {
  test(
    "full repository scan completes within 60 seconds",
    async () => {
      const started = performance.now()
      const report = await detectDuplication({ root: repositoryRoot })
      const elapsed = performance.now() - started

      expect(report.scannedFiles).toBeGreaterThan(100)
      expect(report.tokens).toBeGreaterThan(10_000)
      expect(elapsed).toBeLessThan(60_000)
      expect(DEFAULT_TOKEN_THRESHOLD).toBe(100)
    },
    120_000,
  )
})
