/**
 * The asset scan: classify every non-code asset, run its detector, and report
 * what was not checked.
 *
 * One run produces findings and an explicit coverage table. A type with files
 * and a detector is `checked`; a type with no files is `empty`; a type whose
 * files could not be read (or a candidate extension with no detector at all) is
 * `unchecked`. Nothing is silently dropped: the caller renders `unchecked`
 * zones next to the findings.
 */

import { classifyAssetFiles } from "./classify"
import { buildTypeCoverage, buildUnchecked, collectStackSignals } from "./coverage"
import { scanFiles } from "./scan-files"
import type { AssetAuditOptions, AssetAuditResult } from "./types"

/** Execute the asset scan. Synchronous: every detector is a pure source transform. */
export function runAssetAudit(options: AssetAuditOptions): AssetAuditResult {
  const started = performance.now()
  const classified = classifyAssetFiles(options)
  const scanned = scanFiles(classified, options.root)
  return {
    findings: scanned.findings,
    files: classified.files,
    types: buildTypeCoverage(classified, scanned.countByPath, options),
    unchecked: buildUnchecked(classified.unchecked),
    stackSignals: collectStackSignals(classified),
    durationMs: Math.round(performance.now() - started),
  }
}

/** Compact summary for the common report and the CLI. */
export function renderAssetSummary(result: AssetAuditResult): string {
  const checked = result.types.filter((entry) => entry.status === "checked").length
  const empty = result.types.filter((entry) => entry.status === "empty").length
  const uncheckedTypes = result.types.filter((entry) => entry.status === "unchecked")
  const lines = [
    `assets: ${result.files} file(s) across ${result.types.length} type(s) — ${checked} checked, ${empty} empty, ${uncheckedTypes.length} not fully checked, ${result.findings.length} finding(s), ${result.durationMs}ms`,
  ]
  if (uncheckedTypes.length > 0) {
    lines.push(`  not fully checked: ${uncheckedTypes.map((entry) => `${entry.type} (${entry.reason})`).join(", ")}`)
  }
  if (result.unchecked.length > 0) {
    lines.push(`  unchecked assets: ${result.unchecked.map((entry) => `${entry.id}×${entry.files} (${entry.reason})`).join(", ")}`)
  }
  if (result.stackSignals.length > 0) {
    const stacks = [...new Set(result.stackSignals.map((entry) => entry.stack))].sort()
    lines.push(`  stack signals: ${stacks.join(", ")}`)
  }
  return lines.join("\n")
}
