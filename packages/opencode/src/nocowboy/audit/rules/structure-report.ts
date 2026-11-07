/**
 * Human-readable structure audit report.
 *
 * Two things the report must make visible: the thresholds that produced the
 * findings, and the largest files in the tree (`topFiles`), because the
 * baseline keeps legacy findings out of the "new" list but not out of sight.
 * With a comparison, new, legacy and fixed baseline entries are summarized the
 * same way the graph report does.
 *
 * Pure: formatting only.
 */

import type { AuditFinding } from "../finding"
import type { StructureAuditResult } from "./structure"

interface StructureComparison {
  newFindings: readonly AuditFinding[]
  legacyFindings: readonly AuditFinding[]
  fixed: readonly string[]
}

function pad(value: number, width: number): string {
  return String(value).padStart(width)
}

/** Render a run (and optionally its baseline comparison) as text. */
export function renderStructureAuditText(result: StructureAuditResult, comparison?: StructureComparison): string {
  const { thresholds, stats } = result
  const lines = [
    `structure audit: ${stats.files} source file(s), ${stats.structuredFiles} with structured AST`,
    `thresholds: file ${thresholds.fileLines} line(s), function ${thresholds.functionLines} line(s), complexity ${thresholds.complexity}`,
    `duration: ${Math.round(stats.durationMs)}ms`,
    `findings: ${stats.findings}`,
    "",
    `top files by size (${result.topFiles.length} of ${stats.files}; ! over the ${thresholds.fileLines}-line limit):`,
  ]
  const width = Math.max(4, ...result.topFiles.map((file) => String(file.lines).length))
  for (const file of result.topFiles) {
    lines.push(`  ${pad(file.lines, width)} ${file.overThreshold ? "!" : " "} ${file.path}`)
  }
  if (comparison) {
    lines.push(
      "",
      `new findings: ${comparison.newFindings.length}`,
      `legacy findings (baseline): ${comparison.legacyFindings.length}`,
      `fixed baseline entries: ${comparison.fixed.length}`,
    )
    for (const finding of comparison.newFindings) {
      lines.push(`  ${finding.ruleId} ${finding.path}:${finding.line} ${finding.message}`)
    }
  }
  return lines.join("\n")
}
