/**
 * Classification phase: every candidate asset lands in exactly one type group
 * or in an explicit unchecked bucket (unknown extension, too large, unreadable).
 * The scan never drops a candidate silently.
 */

import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import {
  ASSET_TYPES,
  MAX_ASSET_BYTES,
} from "./catalog"
import { assetExclusionReason, assetExtension, assetTypeForPath, isAssetCandidatePath, listAssetFiles, normalizeAssetPath } from "./paths"
import { isAuditArtifactPath } from "../../artifacts"
import type { AssetAuditOptions } from "./types"

type UncheckedReason = "no-detector" | "too-large" | "unreadable" | "generated" | "fixture" | "backlog"

export interface UncheckedBucket {
  language: string
  reason: UncheckedReason
  files: number
  examples: string[]
}

export interface ClassifiedAssets {
  /** Candidate asset files in scope (typed + unchecked). */
  files: number
  /** Every candidate path, before any type/language filter (usage corpus). */
  candidates: string[]
  /** Type id -> repository-relative paths. */
  groups: Map<string, string[]>
  /** Readable file contents by path. */
  sources: Map<string, string>
  /** Unchecked buckets keyed by a stable id (`svg`, `css:too-large`). */
  unchecked: Map<string, UncheckedBucket>
  /** First reason a type is not fully checked. */
  typeUnchecked: Map<string, UncheckedReason>
}

type ReadResult = { source: string } | { reason: "too-large" | "unreadable" }

export function readText(root: string, path: string): ReadResult {
  let size: number
  try {
    size = statSync(join(root, path)).size
  } catch {
    return { reason: "unreadable" }
  }
  if (size > MAX_ASSET_BYTES) return { reason: "too-large" }
  try {
    return { source: readFileSync(join(root, path), "utf-8") }
  } catch {
    return { reason: "unreadable" }
  }
}

export function addUnchecked(
  map: Map<string, UncheckedBucket>,
  key: string,
  language: string,
  reason: UncheckedReason,
  path: string,
): void {
  const entry = map.get(key) ?? { language, reason, files: 0, examples: [] }
  entry.files += 1
  if (entry.examples.length < 5) entry.examples.push(path)
  map.set(key, entry)
}

function includeType(type: (typeof ASSET_TYPES)[number], options: AssetAuditOptions, language: string | undefined): boolean {
  if (options.types && !options.types.includes(type.id)) return false
  if (language && language !== type.language) return false
  return true
}

export function classifyAssetFiles(options: AssetAuditOptions): ClassifiedAssets {
  const allFiles = (options.files ?? listAssetFiles(options.root)).map(normalizeAssetPath).filter(Boolean)
  const language = options.language?.trim().toLowerCase()
  const groups = new Map<string, string[]>()
  const sources = new Map<string, string>()
  const unchecked = new Map<string, UncheckedBucket>()
  const typeUnchecked = new Map<string, UncheckedReason>()
  const candidates: string[] = []
  let files = 0

  for (const path of allFiles) {
    if (!isAssetCandidatePath(path)) continue
    if (isAuditArtifactPath(options.root, path)) continue
    files += 1
    candidates.push(path)
    // Generated bundles, test fixtures and the human backlog staging area are
    // counted as unchecked instead of being silently skipped.
    const exclusion = assetExclusionReason(path)
    if (exclusion) {
      addUnchecked(unchecked, exclusion, "excluded", exclusion, path)
      continue
    }
    const type = assetTypeForPath(path)
    if (!type) {
      const extension = assetExtension(path) || "extensionless"
      addUnchecked(unchecked, extension, extension, "no-detector", path)
      continue
    }
    if (!includeType(type, options, language)) continue
    const list = groups.get(type.id) ?? []
    list.push(path)
    groups.set(type.id, list)

    const read = readText(options.root, path)
    if ("reason" in read) {
      typeUnchecked.set(type.id, read.reason)
      addUnchecked(unchecked, `${type.id}:${read.reason}`, type.language, read.reason, path)
      continue
    }
    sources.set(path, read.source)
  }

  return { files, candidates, groups, sources, unchecked, typeUnchecked }
}
