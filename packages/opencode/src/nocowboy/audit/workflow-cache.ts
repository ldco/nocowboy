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
 * finding paths stay inside the descriptor as they are.
 *
 * The key is deliberately conservative. A run reuses an entry only when all of
 * the following are identical:
 *
 *   - the contents of every audit source file and every workspace manifest
 *     (the graph and the language packs are pure functions of these);
 *   - the registered rule set and versions, the clean corpus, the graph
 *     constants and this module's revision (the finding producers);
 *   - the baseline file's content (the ratchet's other input);
 *   - the invocation: mode, changed list, scope, language filter and flags.
 *
 * Any difference invalidates. Over-invalidating is cheap; a false cache hit
 * would hide a finding, so the fingerprint never trades completeness for hits.
 *
 * The fingerprint is intentionally tree-wide rather than per file: the graph
 * rules are global, and deriving a cheaper dependency set would risk missing an
 * input. A whole-tree content digest is the smallest sound fingerprint.
 */

import { createHash } from "node:crypto"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { DEFAULT_LAYER_RULES } from "../knowledge-graph/layers"
import { AuditCache, type AuditCacheEntry, type AuditCacheKeyInput } from "./cache"
import { listAuditSourceFiles } from "./capability"
import type { AuditFinding } from "./finding"
import { hashFileContent } from "./incremental"
import { CLEAN_CORPUS } from "./precision/corpus"
import { CORE_RULES } from "./registry"
import {
  DEFAULT_ENTRYPOINT_PATTERNS,
  DEFAULT_IMPORT_ALIASES,
  type GraphAuditResult,
  type SelfReexportCoverage,
} from "./rules/graph"

/** Cache file, inside the gitignored `.nocowboy/` state directory. */
export const AUDIT_WORKFLOW_CACHE_PATH = ".nocowboy/audit/workflow-cache.json"

/**
 * Bump when the workflow's finding production changes without a rule version
 * bump (for example a change to dedupe, target selection or the coverage
 * pipeline). It is part of the rule version, so old entries invalidate.
 */
const AUDIT_WORKFLOW_CACHE_REVISION = "2"

/** Synthetic path for the single run-level entry. */
const WORKFLOW_ENTRY_PATH = "<audit-workflow>"

/** Invocation inputs that change which findings a run produces. */
export interface WorkflowCacheConfig {
  mode: "full" | "diff"
  changed: readonly string[]
  files?: readonly string[]
  filterLanguage?: string
  includeGraph: boolean
  includeLanguagePacks: boolean
  failOnUncoveredChanged: boolean
}

/**
 * Everything a warm run needs to reconstruct the result without scanning.
 * `targets` is the diff zone (or the full scope); it cannot be recomputed
 * without the graph, so it is part of the payload.
 */
interface WorkflowCacheMeta {
  targets: string[]
  detectedWithoutRules: string[]
  graph?: { findings: number; stats: GraphAuditResult["stats"]; selfReexports: SelfReexportCoverage }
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

function sha256(payload: string): string {
  return createHash("sha256").update(payload).digest("hex")
}

function contentHash(root: string, path: string): string {
  try {
    return hashFileContent(readFileSync(join(root, path), "utf-8"))
  } catch {
    return "unreadable"
  }
}

/**
 * Every `package.json` the graph reads: the root plus workspace packages up to
 * depth 3, mirroring `loadWorkspacePackages`. The import resolver and the
 * dead-export rule depend on these manifests, so they participate in the tree
 * fingerprint even though they are not audit source files.
 */
function manifestFiles(root: string): string[] {
  const out: string[] = []
  if (manifestContent(root, ".") !== undefined) out.push("package.json")
  const walk = (dir: string, depth: number): void => {
    if (depth > 3) return
    let entries: string[]
    try {
      entries = readdirSync(join(root, dir))
    } catch {
      return
    }
    for (const name of entries) {
      if (name === "node_modules" || name.startsWith(".")) continue
      const next = dir === "." ? name : `${dir}/${name}`
      let stat
      try {
        stat = statSync(join(root, next))
      } catch {
        continue
      }
      if (!stat.isDirectory()) continue
      if (manifestContent(root, next) !== undefined) out.push(`${next}/package.json`)
      walk(next, depth + 1)
    }
  }
  walk("packages", 0)
  return out.sort()
}

function manifestContent(root: string, dir: string): string | undefined {
  try {
    const value = readFileSync(join(root, dir, "package.json"), "utf-8")
    return value.trim() === "" ? undefined : value
  } catch {
    return undefined
  }
}

/**
 * Content fingerprint of everything the audit reads from the tree: the audit
 * source files plus the workspace manifests. The file list participates, so an
 * addition or a removal changes the hash without relying on a sentinel.
 */
export function auditTreeFingerprint(root: string): string {
  const parts: string[] = []
  for (const file of listAuditSourceFiles(root)) parts.push(file, contentHash(root, file))
  for (const manifest of manifestFiles(root)) parts.push(manifest, contentHash(root, manifest))
  return sha256(parts.join("\u0000"))
}

/** Digest of the finding producers, the baseline and the invocation. */
export function workflowRuleVersion(
  config: WorkflowCacheConfig,
  baselineHash: string,
  registryRules: readonly { language: string; id: string; version: string }[] = CORE_RULES,
): string {
  const rules = registryRules.map((rule) => `${rule.language}/${rule.id}@${rule.version}`).sort()
  return sha256(
    JSON.stringify({
      revision: AUDIT_WORKFLOW_CACHE_REVISION,
      rules,
      corpus: hashFileContent(JSON.stringify(CLEAN_CORPUS)),
      graph: {
        entrypoints: DEFAULT_ENTRYPOINT_PATTERNS.map((pattern) => pattern.source),
        layers: DEFAULT_LAYER_RULES.map((rule) => [rule.pattern.source, rule.layer]),
        aliases: DEFAULT_IMPORT_ALIASES,
      },
      baseline: baselineHash,
      config,
    }),
  )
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
  const runKey = sha256(JSON.stringify([input.config, treeHash, ruleVersion]))
  const key: AuditCacheKeyInput = {
    path: WORKFLOW_ENTRY_PATH,
    fileHash: runKey,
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
  if (meta.graph !== undefined) {
    if (!meta.graph || typeof meta.graph !== "object" || Array.isArray(meta.graph)) return undefined
    const graph = meta.graph as Record<string, unknown>
    if (
      typeof graph.findings !== "number" ||
      !isStats(graph.stats) ||
      !isSelfReexports(graph.selfReexports)
    ) {
      return undefined
    }
  }
  return {
    targets: [...meta.targets],
    detectedWithoutRules: [...meta.detectedWithoutRules],
    ...(meta.graph !== undefined
      ? {
          graph: meta.graph as {
            findings: number
            stats: GraphAuditResult["stats"]
            selfReexports: SelfReexportCoverage
          },
        }
      : {}),
  }
}
