/**
 * Detector phase: run each type's scanner over the classified groups and the
 * project-level CSS rules. Pure input in, findings out.
 */

import { listAuditSourceFiles } from "../../capability"
import type { AuditFinding } from "../../finding"
import { ASSET_TYPES } from "./catalog"
import { readText, type ClassifiedAssets } from "./classify"
import { LineIndex, scanAssetFile, scanCssProject, type CssSource, type CssUsageCorpus } from "./detectors/index"
import { assetExtension, listTextFiles } from "./paths"
import { readTrackedTree } from "./tracked"

const MARKUP_EXTENSIONS = new Set(["html", "htm", "vue", "svelte", "tsx", "jsx", "ts", "js", "mdx"])

function addCorpusFile(root: string, path: string, tokens: Set<string>, used: Set<string>, declared: Set<string>): void {
  const read = readText(root, path)
  if ("reason" in read) return
  for (const match of read.source.matchAll(/[A-Za-z_][\w-]*/g)) tokens.add(match[0])
  for (const match of read.source.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) used.add(match[1])
  for (const match of read.source.matchAll(/(--[A-Za-z0-9_-]+)["']?\s*:/g)) declared.add(match[1])
  // Inline styles and exported constants spell the property as a string:
  // `export const KEYBOARD_INSET_VAR = "--nb-keyboard-inset"`.
  for (const match of read.source.matchAll(/["'](--[A-Za-z0-9_-]+)["']/g)) declared.add(match[1])
  for (const match of read.source.matchAll(/setProperty\(\s*["'](--[A-Za-z0-9_-]+)["']/g)) declared.add(match[1])
}

/**
 * Usage corpus for CSS selectors and `var(--token)` references. The corpus is a
 * conservative superset of real usage, so an "unused" claim is a hypothesis.
 */
export function usageCorpus(root: string, assetFiles: readonly string[]): CssUsageCorpus {
  const tokens = new Set<string>()
  const usedTokens = new Set<string>()
  const declaredTokens = new Set<string>()
  const paths = new Set<string>()
  for (const path of assetFiles) if (MARKUP_EXTENSIONS.has(assetExtension(path))) paths.add(path)
  for (const path of listAuditSourceFiles(root)) paths.add(path)
  for (const path of listTextFiles(root)) paths.add(path)
  for (const path of paths) addCorpusFile(root, path, tokens, usedTokens, declaredTokens)
  return { tokens, usedTokens, declaredTokens }
}

function cssSources(classified: ClassifiedAssets): CssSource[] {
  const out: CssSource[] = []
  for (const path of classified.groups.get("css") ?? []) {
    const source = classified.sources.get(path)
    if (source === undefined) continue
    out.push({ path, source, lines: new LineIndex(source) })
  }
  return out
}

interface ScanFilesResult {
  findings: AuditFinding[]
  countByPath: Map<string, number>
}

export function scanFiles(classified: ClassifiedAssets, root: string): ScanFilesResult {
  const findings: AuditFinding[] = []
  const tracked = readTrackedTree(root)
  for (const type of ASSET_TYPES) {
    for (const path of classified.groups.get(type.id) ?? []) {
      const source = classified.sources.get(path)
      if (source === undefined) continue
      findings.push(...scanAssetFile(type, path, source, root, tracked))
    }
  }
  const css = cssSources(classified)
  if (css.length > 0) findings.push(...scanCssProject(css, usageCorpus(root, classified.candidates)))
  const countByPath = new Map<string, number>()
  for (const finding of findings) countByPath.set(finding.path, (countByPath.get(finding.path) ?? 0) + 1)
  return { findings, countByPath }
}
