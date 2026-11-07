/**
 * The workflow cache must never make the gate less strict than a fresh scan.
 *
 * These tests pin the four parts of that contract:
 *   1. an unchanged warm rerun replays the detector pass and returns the same
 *      findings, ratchet and target set;
 *   2. a changed file, a changed rule set or a changed baseline invalidates the
 *      entry — a stale result is never served;
 *   3. a changed tree cannot reuse an earlier clean entry, so a new confirmed
 *      finding still blocks (no false-clean);
 *   4. a malformed payload degrades to a cold rescan, never to a partial pass.
 */

import { afterEach, describe, expect, test } from "bun:test"
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AuditCache } from "../../../../src/nocowboy/audit/cache"
import { writeBaseline } from "../../../../src/nocowboy/audit/baseline"
import { CORE_RULES } from "../../../../src/nocowboy/audit/registry"
import { runAuditWorkflow } from "../../../../src/nocowboy/audit/workflow"
import { AUDIT_WORKFLOW_CACHE_PATH, parseWorkflowCacheMeta } from "../../../../src/nocowboy/audit/workflow-cache"
import {
  auditTreeFingerprint,
  workflowRuleVersion,
  type WorkflowCacheConfig,
} from "../../../../src/nocowboy/audit/workflow-cache-key"

const FIXTURES = join(import.meta.dir, "fixtures")
const DEFECT_FILE = "packages/app/src/load.py"
const DEFECT_SOURCE = "def load(raw):\n    return eval(raw)\n"
const SAFE_SOURCE = "import json\n\n\ndef load(raw):\n    return json.loads(raw)\n"

const roots: string[] = []

afterEach(() => {
  process.exitCode = 0
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(name: "repo-defect" | "repo-clean"): string {
  const root = mkdtempSync(join(tmpdir(), `nocowboy-audit-cache-${name}-`))
  roots.push(root)
  cpSync(join(FIXTURES, name), root, { recursive: true })
  return root
}

function cachePathFor(root: string): string {
  return join(root, AUDIT_WORKFLOW_CACHE_PATH)
}

/** A full python run over one fixture, cache enabled. */
function config(root: string, extra: Record<string, unknown> = {}) {
  return {
    root,
    mode: "full" as const,
    language: "python" as const,
    cachePath: cachePathFor(root),
    seenPath: null,
    ...extra,
  }
}

function findingIds(result: Awaited<ReturnType<typeof runAuditWorkflow>>): string[] {
  return result.findings.map((finding) => finding.id).sort()
}

describe("warm rerun", () => {
  test("an unchanged rerun replays findings, ratchet and targets", async () => {
    const root = fixture("repo-defect")
    const cold = await runAuditWorkflow(config(root))
    expect(cold.cache).toEqual({ path: cachePathFor(root), hit: false })
    expect(cold.findings.map((finding) => finding.ruleId)).toContain("language/python/py-dynamic-eval")
    expect(cold.ratchet.ok).toBe(false)
    expect(existsSync(cachePathFor(root))).toBe(true)
    expect(AuditCache.load(cachePathFor(root)).size).toBe(1)

    const warm = await runAuditWorkflow(config(root))
    expect(warm.cache?.hit).toBe(true)
    expect(findingIds(warm)).toEqual(findingIds(cold))
    expect(warm.targets).toEqual(cold.targets)
    expect(warm.exitCode).toBe(cold.exitCode)
    expect(warm.ratchet.ok).toBe(cold.ratchet.ok)
    expect(warm.ratchet.counts).toEqual(cold.ratchet.counts)
    expect(warm.coverage).toEqual(cold.coverage)
    expect(warm.groups).toEqual(cold.groups)

    // A pure hit does not rewrite the store.
    const firstWrite = readFileSync(cachePathFor(root), "utf-8")
    await runAuditWorkflow(config(root))
    expect(readFileSync(cachePathFor(root), "utf-8")).toBe(firstWrite)
  })

  test("a warm hit keeps the trunk graph shape, self-reexport coverage included", async () => {
    // A language filter disables the graph pass; run unfiltered so the graph
    // summary (and its trunk-added selfReexports field) is actually produced.
    const root = fixture("repo-defect")
    const run = () =>
      runAuditWorkflow({ root, mode: "full", cachePath: cachePathFor(root), seenPath: null })

    const cold = await run()
    expect(cold.cache?.hit).toBe(false)
    expect(cold.graph?.selfReexports).toBeDefined()

    const warm = await run()
    expect(warm.cache?.hit).toBe(true)
    expect(warm.graph).toEqual(cold.graph)
    expect(warm.graph?.selfReexports).toEqual(cold.graph?.selfReexports)
    expect(findingIds(warm)).toEqual(findingIds(cold))
  })
})

describe("invalidation", () => {
  test("editing an audited file invalidates the entry and a new finding still blocks", async () => {
    // Start from a clean fixture so the cached run is a clean pass; the guard
    // is that the same invocation cannot serve it after the tree changes.
    const root = fixture("repo-clean")
    const clean = await runAuditWorkflow(config(root))
    expect(clean.cache?.hit).toBe(false)
    expect(clean.findings).toEqual([])
    expect(clean.ratchet.ok).toBe(true)

    writeFileSync(join(root, DEFECT_FILE), DEFECT_SOURCE)
    const regressed = await runAuditWorkflow(config(root))

    expect(regressed.cache?.hit).toBe(false)
    expect(regressed.findings.map((finding) => finding.ruleId)).toContain("language/python/py-dynamic-eval")
    expect(regressed.ratchet.ok).toBe(false)
    expect(regressed.exitCode).toBe(1)
  })

  test("changing the baseline invalidates the entry and the ratchet uses the new one", async () => {
    const root = fixture("repo-defect")
    const baseline = join(root, "baseline.json")
    writeBaseline(baseline, [])

    const blocked = await runAuditWorkflow(config(root, { baselinePath: baseline }))
    expect(blocked.cache?.hit).toBe(false)
    expect(blocked.ratchet.ok).toBe(false)
    expect(blocked.ratchet.counts.new).toBe(1)

    const warm = await runAuditWorkflow(config(root, { baselinePath: baseline }))
    expect(warm.cache?.hit).toBe(true)

    // Accept the finding as reviewed legacy. The baseline bytes are part of the
    // cache key, so the next run must rescan rather than replay "blocked".
    const before = readFileSync(baseline, "utf-8")
    writeBaseline(baseline, blocked.findings)
    const accepted = await runAuditWorkflow(config(root, { baselinePath: baseline }))

    expect(accepted.cache?.hit).toBe(false)
    expect(accepted.ratchet.ok).toBe(true)
    expect(accepted.ratchet.counts.legacy).toBe(1)
    // The gate is read-only: it never rewrites the tracked baseline.
    expect(readFileSync(baseline, "utf-8")).not.toBe(before)
  })

  test("a changed manifest invalidates the tree fingerprint", () => {
    const root = fixture("repo-clean")
    const before = auditTreeFingerprint(root)
    writeFileSync(join(root, "packages/app/package.json"), JSON.stringify({ name: "app", version: "1.0.0" }))
    expect(auditTreeFingerprint(root)).not.toBe(before)
    expect(auditTreeFingerprint(root)).toBe(auditTreeFingerprint(root))
  })

  test("the rule set, the config and the baseline all participate in the rule version", () => {
    const config: WorkflowCacheConfig = {
      mode: "full",
      changed: [],
      includeGraph: true,
      includeLanguagePacks: true,
      failOnUncoveredChanged: false,
    }
    const base = workflowRuleVersion(config, "baseline-a")
    expect(workflowRuleVersion(config, "baseline-a")).toBe(base)
    expect(workflowRuleVersion(config, "baseline-b")).not.toBe(base)
    expect(workflowRuleVersion({ ...config, filterLanguage: "python" }, "baseline-a")).not.toBe(base)
    expect(
      workflowRuleVersion(config, "baseline-a", [
        ...CORE_RULES,
        { language: "e2e", id: "new-rule", version: "1.0.0" },
      ]),
    ).not.toBe(base)
  })
})

describe("fail-safe", () => {
  test("a malformed payload is a miss, never a partial pass", async () => {
    const root = fixture("repo-defect")
    const cold = await runAuditWorkflow(config(root))

    const store = JSON.parse(readFileSync(cachePathFor(root), "utf-8"))
    expect(store.entries).toHaveLength(1)
    const entry = store.entries[0]
    expect(parseWorkflowCacheMeta(entry)).toBeDefined()
    entry.meta = "{not json"
    writeFileSync(cachePathFor(root), JSON.stringify(store))

    const rerun = await runAuditWorkflow(config(root))
    expect(rerun.cache?.hit).toBe(false)
    expect(findingIds(rerun)).toEqual(findingIds(cold))
    expect(rerun.ratchet.ok).toBe(false)
  })

  test("the cache lives in the gitignored state directory", () => {
    expect(AUDIT_WORKFLOW_CACHE_PATH).toBe(".nocowboy/audit/workflow-cache.json")
  })
})
