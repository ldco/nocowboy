/**
 * Persistent result cache for the audit workflow.
 *
 * The gate already runs the same workflow on every commit, and a full graph
 * audit costs tens of seconds even when the tree did not change. This module is
 * the wiring that puts the existing `AuditCache` (cache.ts) in front of
 * `runAuditWorkflow`: the expensive detector pass is skipped when an identical
 * invocation already ran on an identical tree.
 *
 * One cache entry represents one whole workflow run. The entry is stored under
 * a synthetic path so the store keeps exactly one record per run key; the real
 * finding paths stay inside the descriptor as they are. The key derivation
 * lives in `workflow-cache-key.ts`.
 */

import { readFileSync } from "node:fs"
import { AuditCache, type AuditCacheEntry, type AuditCacheKeyInput } from "./cache"
import type { AuditFinding } from "./finding"
import { hashFileContent } from "./incremental"
import type { GraphAuditResult, SelfReexportCoverage } from "./rules/graph"
import { auditTreeFingerprint, workflowRuleVersion, type WorkflowCacheConfig } from "./workflow-cache-key"

/** Cache file, inside the gitignored `.nocowboy/` state directory. */
export const AUDIT_WORKFLOW_CACHE_PATH = ".nocowboy/audit/workflow-cache.json"

/** Synthetic path for the single run-level entry. */
const WORKFLOW_ENTRY_PATH = "<audit-workflow>"

type GraphMeta = {
  findings: number
  stats: GraphAuditResult["stats"]
  selfReexports: SelfReexportCoverage
}

/**
 * Everything a warm run needs to reconstruct the result without scanning.
 * `targets` is the diff zone (or the full scope); it cannot be recomputed
 * without the graph, so it is part of the payload.
 */
interface WorkflowCacheMeta {
  targets: string[]
  detectedWithoutRules: string[]
  graph?: GraphMeta
}

interface WorkflowCacheSession {
  /** The persisted cache file. */
  readonly path: string
  /** A valid previous run for this exact key, or undefined. */
  entry(): AuditCacheEntry | undefined
  /** Record this run's findings and metadata. */
  store(findings: readonly AuditFinding[], meta: WorkflowCacheMeta): void
  /** Persist the store; a pure hit writes nothing. */
  save(): void
}

function baselineContentHash(baselinePath: string): string {
  try {
    return hashFileContent(readFileSync(baselinePath, "utf-8"))
  } catch {
    return "absent"
  }
}

/** Open the cache for one invocation, or return a no-op session when disabled. */
export function openWorkflowCache(input: {
  cachePath: string
  root: string
  baselinePath: string
  config: WorkflowCacheConfig
}): WorkflowCacheSession {
  const treeHash = auditTreeFingerprint(input.root)
  const ruleVersion = workflowRuleVersion(input.config, baselineContentHash(input.baselinePath))
  const key: AuditCacheKeyInput = {
    path: WORKFLOW_ENTRY_PATH,
    fileHash: hashFileContent(JSON.stringify([input.config, treeHash, ruleVersion])),
    ruleVersion,
    graphHash: treeHash,
  }
  const cache = AuditCache.load(input.cachePath)
  return {
    path: input.cachePath,
    entry: () => cache.getEntry(key),
    store: (findings, meta) => cache.set(key, findings, JSON.stringify(meta)),
    save: () => cache.save(),
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string")
}

function isStats(value: unknown): value is GraphAuditResult["stats"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const stats = value as Record<string, unknown>
  return (
    typeof stats.files === "number" &&
    typeof stats.structuredFiles === "number" &&
    typeof stats.findings === "number" &&
    typeof stats.durationMs === "number"
  )
}

function isSelfReexports(value: unknown): value is SelfReexportCoverage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const coverage = value as Record<string, unknown>
  return typeof coverage.statements === "number" && isStringArray(coverage.files)
}

/** `undefined` is a valid absent graph; anything else must be a full summary. */
function isGraphMeta(value: unknown): boolean {
  if (value === undefined) return true
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const graph = value as Record<string, unknown>
  return typeof graph.findings === "number" && isStats(graph.stats) && isSelfReexports(graph.selfReexports)
}

/**
 * Parse a stored payload. A malformed payload is a miss, not a partial result:
 * a run that cannot prove its targets and coverage must rescan.
 */
export function parseWorkflowCacheMeta(entry: AuditCacheEntry): WorkflowCacheMeta | undefined {
  if (entry.meta === undefined) return undefined
  let value: unknown
  try {
    value = JSON.parse(entry.meta)
  } catch {
    return undefined
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const meta = value as Record<string, unknown>
  if (!isStringArray(meta.targets)) return undefined
  if (!isStringArray(meta.detectedWithoutRules)) return undefined
  if (!isGraphMeta(meta.graph)) return undefined
  return {
    targets: [...meta.targets],
    detectedWithoutRules: [...meta.detectedWithoutRules],
    ...(meta.graph !== undefined ? { graph: meta.graph as GraphMeta } : {}),
  }
}
