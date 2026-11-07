/**
 * Coverage phase: turn classified groups into the type table, the unchecked
 * buckets and the stack signals. A type with files and no reason is `checked`;
 * nothing here can turn an unreadable file into a clean result.
 */

import { ASSET_TYPES } from "./catalog"
import type { ClassifiedAssets, UncheckedBucket } from "./classify"
import { isStackManifestPath, stackFromManifest } from "./stack"
import type { AssetAuditOptions, AssetTypeCoverage, AssetUnchecked, StackSignal } from "./types"

function includeType(type: (typeof ASSET_TYPES)[number], options: AssetAuditOptions): boolean {
  if (options.types && !options.types.includes(type.id)) return false
  const language = options.language?.trim().toLowerCase()
  return !language || language === type.language
}

function findingsFor(paths: readonly string[], countByPath: ReadonlyMap<string, number>): number {
  return paths.reduce((total, path) => total + (countByPath.get(path) ?? 0), 0)
}

export function buildTypeCoverage(
  classified: ClassifiedAssets,
  countByPath: ReadonlyMap<string, number>,
  options: AssetAuditOptions,
): AssetTypeCoverage[] {
  const out: AssetTypeCoverage[] = []
  for (const type of ASSET_TYPES) {
    if (!includeType(type, options)) continue
    const paths = classified.groups.get(type.id) ?? []
    const reason = classified.typeUnchecked.get(type.id)
    out.push({
      type: type.id,
      title: type.title,
      language: type.language,
      status: reason ? "unchecked" : paths.length > 0 ? "checked" : "empty",
      files: paths.length,
      findings: findingsFor(paths, countByPath),
      detectors: type.detectors,
      ...(reason ? { reason } : {}),
    })
  }
  return out
}

export function buildUnchecked(buckets: ReadonlyMap<string, UncheckedBucket>): AssetUnchecked[] {
  return [...buckets.entries()]
    .map(([id, entry]) => ({ id, language: entry.language, reason: entry.reason, files: entry.files, examples: [...entry.examples] }))
    .sort((left, right) => left.id.localeCompare(right.id))
}

export function collectStackSignals(classified: ClassifiedAssets): StackSignal[] {
  const signals: StackSignal[] = []
  const seen = new Set<string>()
  for (const [path, source] of classified.sources) {
    if (!isStackManifestPath(path)) continue
    for (const stack of stackFromManifest(path, source)) {
      const key = `${stack}\u0000${path}`
      if (seen.has(key)) continue
      seen.add(key)
      signals.push({ stack, manifest: path })
    }
  }
  return signals.sort((left, right) => left.stack.localeCompare(right.stack) || left.manifest.localeCompare(right.manifest))
}
