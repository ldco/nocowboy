import { describe, expect, test } from "bun:test"
import { cpSync, existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AUDIT_CACHE_VERSION, AuditCache, AuditCacheError, auditCacheKey, parseCache } from "@/nocowboy/audit/cache"
import { createFinding } from "@/nocowboy/audit/finding"
import {
  buildGraphIndex,
  diffZone,
  incrementalTargets,
  zoneGraphHash,
} from "@/nocowboy/audit/incremental"
import {
  AUDIT_BUDGET_EXHAUSTED_EXIT_CODE,
  AUDIT_EXIT_INCOMPLETE,
  runIncrementalAudit,
  ruleVersionDigest,
  type AuditDetector,
  type AuditDetectorInput,
} from "@/nocowboy/audit/incremental-run"
import { buildAstGraph } from "@/nocowboy/knowledge-graph/ast"

const ZONE = join(import.meta.dir, "fixtures/zone")
const ZONE_FILES = ["a.ts", "b.ts", "c.ts", "entry.ts"]
const BIG_BUDGET = { maxTokens: 1_000_000, maxDurationMs: 60_000 }

class SemanticProbe implements AuditDetector {
  readonly detector = "semantic" as const
  readonly estimatedTokens = 100
  calls: string[] = []
  neighbors = new Map<string, readonly string[]>()

  constructor(
    readonly id = "test/semantic",
    readonly version = "1.0.0",
  ) {}

  async run(input: AuditDetectorInput) {
    this.calls.push(input.path)
    this.neighbors.set(input.path, input.neighbors)
    return {
      findings: [
        createFinding({
          language: "typescript",
          ruleId: this.id,
          ruleVersion: this.version,
          severity: "info",
          confidence: "confirmed",
          detector: "semantic",
          path: input.path,
          line: 1,
          symbol: "probe",
          evidence: [`semantic detector visited ${input.path}`],
          repro: "bun run --cwd packages/opencode test nocowboy/audit/incremental",
          message: `semantic probe finding in ${input.path}`,
        }),
      ],
      tokensUsed: this.estimatedTokens,
      llmCalls: 1,
    }
  }
}

function workspaceCache(): string {
  return join(mkdtempSync(join(tmpdir(), "audit-incremental-")), "cache.json")
}

function copyZone(): string {
  const root = mkdtempSync(join(tmpdir(), "audit-zone-"))
  cpSync(ZONE, root, { recursive: true })
  return root
}

describe("incremental cache", () => {
  test("an unchanged re-run makes zero LLM calls", async () => {
    const cachePath = workspaceCache()
    const first = new SemanticProbe()
    const one = await runIncrementalAudit({
      root: ZONE,
      files: ZONE_FILES,
      detectors: [first],
      budget: BIG_BUDGET,
      cachePath,
    })

    expect(one.llmCalls).toBe(ZONE_FILES.length)
    expect(one.cacheMisses).toBe(ZONE_FILES.length)
    expect(one.cacheHits).toBe(0)
    expect([...first.calls].sort()).toEqual([...ZONE_FILES].sort())
    expect(one.exitCode).toBe(1)

    const second = new SemanticProbe()
    const two = await runIncrementalAudit({
      root: ZONE,
      files: ZONE_FILES,
      detectors: [second],
      budget: BIG_BUDGET,
      cachePath,
    })

    // THE critical guarantee: a semantic detector on an unchanged tree is
    // never entered, so the re-run costs zero LLM calls.
    expect(two.llmCalls).toBe(0)
    expect(second.calls).toEqual([])
    expect(two.cacheHits).toBe(ZONE_FILES.length)
    expect(two.cacheMisses).toBe(0)
    expect(two.findings.map((finding) => finding.id).sort()).toEqual(
      one.findings.map((finding) => finding.id).sort(),
    )
    expect(two.exitCode).toBe(1)
  })

  test("the cache key includes the file hash, rule version and graph hash", () => {
    const base = { path: "a.ts", fileHash: "file-1", ruleVersion: "probe@1.0.0", graphHash: "graph-1" }
    const key = auditCacheKey(base)

    expect(auditCacheKey({ ...base, fileHash: "file-2" })).not.toBe(key)
    expect(auditCacheKey({ ...base, ruleVersion: "probe@1.0.1" })).not.toBe(key)
    expect(auditCacheKey({ ...base, graphHash: "graph-2" })).not.toBe(key)
    // Normalization must not invent a second key for `.//a.ts`.
    expect(auditCacheKey({ ...base, path: "./a.ts" })).toBe(key)
  })

  test("bumping a detector version invalidates the persisted results", async () => {
    const cachePath = workspaceCache()
    await runIncrementalAudit({
      root: ZONE,
      files: ZONE_FILES,
      detectors: [new SemanticProbe("test/semantic", "1.0.0")],
      budget: BIG_BUDGET,
      cachePath,
    })

    const bumped = new SemanticProbe("test/semantic", "1.0.1")
    const report = await runIncrementalAudit({
      root: ZONE,
      files: ZONE_FILES,
      detectors: [bumped],
      budget: BIG_BUDGET,
      cachePath,
    })

    expect(report.cacheHits).toBe(0)
    expect(report.llmCalls).toBe(ZONE_FILES.length)
    expect([...bumped.calls].sort()).toEqual([...ZONE_FILES].sort())
    expect(ruleVersionDigest([bumped])).not.toBe(ruleVersionDigest([new SemanticProbe("test/semantic", "1.0.0")]))
  })

  test("a cache from another store version is discarded, not trusted", () => {
    const path = workspaceCache()
    writeFileSync(
      path,
      JSON.stringify({
        version: AUDIT_CACHE_VERSION + 1,
        entries: [
          {
            path: "a.ts",
            fileHash: "h",
            ruleVersion: "probe@1.0.0",
            graphHash: "g",
            findings: [],
          },
        ],
      }),
    )

    expect(AuditCache.load(path).size).toBe(0)
  })

  test("a corrupt cache degrades to a cold cache while parseCache stays strict", () => {
    const path = workspaceCache()
    const json = JSON.stringify({ version: AUDIT_CACHE_VERSION, entries: [{ path: "a.ts" }] })
    writeFileSync(path, json)

    // The cache is disposable derived state: a corrupt store must not fail the
    // audit. The strict format parser still rejects it for direct callers.
    expect(AuditCache.load(path).size).toBe(0)
    expect(() => parseCache(json)).toThrow(AuditCacheError)
    expect(() => parseCache(json)).toThrow("invalid audit cache entry")
  })

  test("a corrupt cache file does not crash the run and is rewritten", async () => {
    const cachePath = workspaceCache()
    writeFileSync(cachePath, "{not json")
    const probe = new SemanticProbe()
    const report = await runIncrementalAudit({
      root: ZONE,
      files: ["a.ts"],
      detectors: [probe],
      budget: BIG_BUDGET,
      cachePath,
    })

    expect(report.llmCalls).toBe(1)
    expect(report.exitCode).toBe(1)
    expect(AuditCache.load(cachePath).size).toBe(1)
  })

  test("a new hash for the same path evicts the stale entry", () => {
    const cache = AuditCache.load(workspaceCache())
    const first = { path: "a.ts", fileHash: "h1", ruleVersion: "probe@1.0.0", graphHash: "g1" }
    const second = { ...first, fileHash: "h2" }

    cache.set(first, [])
    expect(cache.size).toBe(1)
    cache.set(second, [])

    expect(cache.size).toBe(1)
    expect(cache.entries()).toHaveLength(1)
    expect(cache.entries()[0]?.fileHash).toBe("h2")
    expect(cache.has(first)).toBe(false)
    expect(cache.has(second)).toBe(true)
  })

  test("a clean cache is not rewritten by save; set marks it dirty", () => {
    const path = workspaceCache()
    const input = { path: "a.ts", fileHash: "h1", ruleVersion: "probe@1.0.0", graphHash: "g1" }
    const cache = AuditCache.load(path)

    expect(cache.dirty).toBe(false)
    cache.save()
    expect(existsSync(path)).toBe(false)

    cache.set(input, [])
    expect(cache.dirty).toBe(true)
    cache.save()
    expect(cache.dirty).toBe(false)
    expect(AuditCache.load(path).has(input)).toBe(true)
  })
})

describe("diff-mode zones", () => {
  test("one changed file invalidates its callers and callees, nothing else", async () => {
    const graph = await buildAstGraph(ZONE, { files: ZONE_FILES })
    const index = buildGraphIndex(graph)
    const zone = diffZone(["a.ts"], index)

    expect(zone.changed).toEqual(["a.ts"])
    expect(zone.callers).toEqual(["entry.ts"])
    expect(zone.callees).toEqual(["b.ts"])
    expect(zone.files).toEqual(["a.ts", "b.ts", "entry.ts"])
    expect(zone.files).not.toContain("c.ts")
    expect(incrementalTargets(["a.ts"], index, new Set(ZONE_FILES))).toEqual(["a.ts", "b.ts", "entry.ts"])
  })

  test("the graph hash changes with a zone member and ignores generatedAt", async () => {
    const graph = await buildAstGraph(ZONE, { files: ZONE_FILES })
    const index = buildGraphIndex(graph)
    const hashes = new Map(ZONE_FILES.map((file) => [file, `hash:${file}`]))
    const read = (path: string) => hashes.get(path) ?? "missing"

    const before = zoneGraphHash("a.ts", index, read)
    const changed = zoneGraphHash("a.ts", index, (path) =>
      path === "a.ts" ? "hash:a.ts:changed" : read(path),
    )
    expect(changed).not.toBe(before)

    const later = { ...graph, generatedAt: graph.generatedAt + 1_000 }
    expect(zoneGraphHash("a.ts", buildGraphIndex(later), read)).toBe(before)
  })

  test("the runner re-checks only the changed file's zone", async () => {
    const root = copyZone()
    const cachePath = workspaceCache()
    await runIncrementalAudit({
      root,
      files: ZONE_FILES,
      detectors: [new SemanticProbe()],
      budget: BIG_BUDGET,
      cachePath,
    })

    writeFileSync(join(root, "a.ts"), 'import { b } from "./b"\n\nexport function a() {\n  return b() + 1\n}\n')

    const probe = new SemanticProbe()
    const report = await runIncrementalAudit({
      root,
      files: ZONE_FILES,
      changed: ["a.ts"],
      detectors: [probe],
      budget: BIG_BUDGET,
      cachePath,
    })

    // Diff-mode includes graph neighbours, not only the changed file.
    expect([...probe.calls].sort()).toEqual(["a.ts", "b.ts", "entry.ts"])
    expect(probe.calls).not.toContain("c.ts")
    expect(probe.neighbors.get("a.ts")).toEqual(["b.ts", "entry.ts"])
    expect(report.coverage.totalFiles).toBe(3)
    expect(report.coverage.checkedFiles).toEqual(["a.ts", "b.ts", "entry.ts"])
    expect(report.cacheHits).toBe(0)
    expect(report.cacheMisses).toBe(3)
  })
})

describe("budget", () => {
  test("refuses a run with no detector", async () => {
    await expect(
      runIncrementalAudit({
        root: ZONE,
        files: ZONE_FILES,
        detectors: [],
        budget: BIG_BUDGET,
        cachePath: workspaceCache(),
      }),
    ).rejects.toThrow("at least one detector")
  })

  test("exhaustion reports coverage and the unchecked list with exit code 3", async () => {
    const probe = new SemanticProbe()
    const report = await runIncrementalAudit({
      root: ZONE,
      files: ZONE_FILES,
      detectors: [probe],
      budget: { maxTokens: 150, maxDurationMs: 60_000 },
      cachePath: workspaceCache(),
    })

    expect(AUDIT_BUDGET_EXHAUSTED_EXIT_CODE).toBe(3)
    expect(report.exitCode).toBe(3)
    expect(report.budget.exhausted).toBe(true)
    expect(report.budget.reason).toBe("tokens")
    expect(report.budget.tokensUsed).toBe(100)
    expect(report.complete).toBe(false)

    // A partial run still reports what it checked and what it did not.
    expect(report.coverage.totalFiles).toBe(4)
    expect(report.coverage.checkedFiles).toEqual(["a.ts"])
    expect(report.coverage.uncheckedFiles).toEqual(["b.ts", "c.ts", "entry.ts"])
    expect(report.coverage.unchecked).toHaveLength(3)
    expect(report.coverage.unchecked.every((item) => item.reason === "token-budget")).toBe(true)
    expect(report.findings).toHaveLength(1)
    expect(report.llmCalls).toBe(1)
  })

  test("a budget-stopped run resumes from the cache instead of repeating paid work", async () => {
    const cachePath = workspaceCache()
    const first = new SemanticProbe()
    const one = await runIncrementalAudit({
      root: ZONE,
      files: ZONE_FILES,
      detectors: [first],
      budget: { maxTokens: 150, maxDurationMs: 60_000 },
      cachePath,
    })
    expect(one.coverage.checkedFiles).toEqual(["a.ts"])
    expect(one.llmCalls).toBe(1)

    const second = new SemanticProbe()
    const two = await runIncrementalAudit({
      root: ZONE,
      files: ZONE_FILES,
      detectors: [second],
      budget: BIG_BUDGET,
      cachePath,
    })

    expect(two.cacheHits).toBe(1)
    expect([...second.calls].sort()).toEqual(["b.ts", "c.ts", "entry.ts"])
    expect(two.llmCalls).toBe(3)
    expect(two.coverage.checkedFiles).toEqual([...ZONE_FILES].sort())
    expect(two.findings).toHaveLength(4)
  })

  test("a mid-file stop keeps the findings already obtained", async () => {
    const first = new SemanticProbe("test/first", "1.0.0")
    const second = new SemanticProbe("test/second", "1.0.0")
    const report = await runIncrementalAudit({
      root: ZONE,
      files: ZONE_FILES,
      detectors: [first, second],
      budget: { maxTokens: 150, maxDurationMs: 60_000 },
      cachePath: workspaceCache(),
    })

    expect(report.exitCode).toBe(AUDIT_BUDGET_EXHAUSTED_EXIT_CODE)
    expect(report.budget.reason).toBe("tokens")
    // The file is not fully checked, so it is not cached and not claimed as
    // checked, but the finding from the detector that did run is not lost.
    expect(report.coverage.checkedFiles).toEqual([])
    expect(report.coverage.completedChecks).toBe(1)
    expect(report.findings.map((finding) => finding.ruleId)).toEqual(["test/first"])
    expect(report.coverage.unchecked).toHaveLength(7)
    expect(report.coverage.unchecked.every((item) => item.reason === "token-budget")).toBe(true)
    expect(report.findings).toHaveLength(1)
  })

  test("an underestimated detector still stops when the real spend passes the cap", async () => {
    class OverspendingProbe extends SemanticProbe {
      override async run(input: AuditDetectorInput) {
        const result = await super.run(input)
        return { ...result, tokensUsed: 500 }
      }
    }

    const probe = new OverspendingProbe()
    const report = await runIncrementalAudit({
      root: ZONE,
      files: ZONE_FILES,
      detectors: [probe],
      budget: { maxTokens: 250, maxDurationMs: 60_000 },
      cachePath: workspaceCache(),
    })

    expect(report.exitCode).toBe(AUDIT_BUDGET_EXHAUSTED_EXIT_CODE)
    expect(report.budget.reason).toBe("tokens")
    expect(report.budget.tokensUsed).toBe(500)
    // The current file's only detector did run; the rest of the tree is not
    // claimed as checked.
    expect(report.coverage.checkedFiles).toEqual(["a.ts"])
    expect(report.coverage.uncheckedFiles).toEqual(["b.ts", "c.ts", "entry.ts"])
    expect(report.coverage.unchecked).toHaveLength(3)
    expect(report.findings).toHaveLength(1)
  })

  test("the time budget stops before the first check", async () => {
    const probe = new SemanticProbe()
    const report = await runIncrementalAudit({
      root: ZONE,
      files: ZONE_FILES,
      detectors: [probe],
      budget: { maxTokens: 1_000, maxDurationMs: 0 },
      cachePath: workspaceCache(),
    })

    expect(report.exitCode).toBe(AUDIT_BUDGET_EXHAUSTED_EXIT_CODE)
    expect(report.budget.reason).toBe("time")
    expect(report.coverage.checkedFiles).toEqual([])
    expect(report.coverage.uncheckedFiles).toEqual([...ZONE_FILES].sort())
    expect(report.coverage.unchecked.every((item) => item.reason === "time-budget")).toBe(true)
    expect(probe.calls).toEqual([])
  })
})

describe("incomplete runs", () => {
  test("a failing detector yields exit 2 and records the failure", async () => {
    class FailingProbe implements AuditDetector {
      readonly id = "test/failing"
      readonly version = "1.0.0"
      readonly detector = "semantic" as const
      readonly estimatedTokens = 100

      async run(): Promise<never> {
        throw new Error("detector exploded")
      }
    }

    const report = await runIncrementalAudit({
      root: ZONE,
      files: ["a.ts"],
      detectors: [new FailingProbe()],
      budget: BIG_BUDGET,
      cachePath: workspaceCache(),
    })

    expect(AUDIT_EXIT_INCOMPLETE).toBe(2)
    expect(report.exitCode).toBe(2)
    expect(report.budget.exhausted).toBe(false)
    expect(report.complete).toBe(false)
    expect(report.coverage.checkedFiles).toEqual([])
    expect(report.coverage.unchecked).toEqual([
      { path: "a.ts", detectorId: "test/failing", reason: "detector-error", detail: "detector exploded" },
    ])
  })

  test("an unreadable file yields exit 2 without calling the detector", async () => {
    const probe = new SemanticProbe()
    const report = await runIncrementalAudit({
      root: ZONE,
      files: ["a.ts"],
      detectors: [probe],
      budget: BIG_BUDGET,
      cachePath: workspaceCache(),
      readSource: () => {
        throw new Error("EACCES: permission denied")
      },
    })

    expect(report.exitCode).toBe(AUDIT_EXIT_INCOMPLETE)
    expect(report.llmCalls).toBe(0)
    expect(probe.calls).toEqual([])
    expect(report.coverage.checkedFiles).toEqual([])
    expect(report.coverage.unchecked).toEqual([
      { path: "a.ts", detectorId: "test/semantic", reason: "unreadable", detail: "EACCES: permission denied" },
    ])
  })
})
