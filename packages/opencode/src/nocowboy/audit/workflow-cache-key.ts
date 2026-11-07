/**
 * Key derivation for the audit workflow cache.
 *
 * A run may reuse a cached result only when every input that produced its
 * findings is identical. This module owns that fingerprint:
 *
 *   - the contents of every audit source file and every workspace manifest
 *     (the graph and the language packs are pure functions of these);
 *   - the registered rule set and versions, the clean corpus, the graph
 *     constants and the cache revision (the finding producers);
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
import { listAuditSourceFiles } from "./capability"
import { hashFileContent } from "./incremental"
import { CLEAN_CORPUS } from "./precision/corpus"
import { CORE_RULES } from "./registry"
import { DEFAULT_ENTRYPOINT_PATTERNS, DEFAULT_IMPORT_ALIASES } from "./rules/graph"

/**
 * Bump when the workflow's finding production changes without a rule version
 * bump (for example a change to dedupe, target selection or the coverage
 * pipeline). It is part of the rule version, so old entries invalidate.
 */
const AUDIT_WORKFLOW_CACHE_REVISION = "2"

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

function manifestContent(root: string, dir: string): string | undefined {
  try {
    const value = readFileSync(join(root, dir, "package.json"), "utf-8")
    return value.trim() === "" ? undefined : value
  } catch {
    return undefined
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
