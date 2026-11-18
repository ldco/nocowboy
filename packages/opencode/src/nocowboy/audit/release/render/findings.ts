// Self re-exports, the findings themselves and the unchecked zones.

import { GRAPH_RULE_IDS } from "../../rules/graph"
import { findingLine, ruleRows } from "./labels"
import { renderRequirementsSection, renderReviewSection, renderRoutingSection } from "./sections"
import type { AuditReportData } from "../types/data"

export function selfReexportsSection(data: AuditReportData): string[] {
  const lines: string[] = []
  lines.push("## Self re-exports (namespace convention)")
  lines.push("")
  const selfReexports = data.graph?.selfReexports ?? { statements: 0, files: [] }
  const unclassifiedSelf = data.hypothesis.filter(
    (finding) => finding.ruleId === GRAPH_RULE_IDS.selfReexports && finding.message.includes("could not be classified"),
  ).length
  if (selfReexports.statements === 0) {
    lines.push(
      "None. A file whose specifier resolves to itself is reported by `graph/self-reexport` as non-blocking coverage, never as an import cycle.",
    )
  } else {
    lines.push(
      `${selfReexports.statements} namespace re-export(s) in ${selfReexports.files.length} file(s). This is the accepted ` +
        '`export * as X from "."` convention: it is not an inter-module cycle and cannot block a merge.',
    )
    lines.push("")
    for (const file of selfReexports.files.slice(0, 40)) lines.push(`- \`${file}\``)
    if (selfReexports.files.length > 40) {
      lines.push(`- … ${selfReexports.files.length - 40} more`)
    }
  }
  if (unclassifiedSelf > 0) {
    lines.push("")
    lines.push(
      `${unclassifiedSelf} further self reference(s) could not be classified as a re-export or an import and are coverage only.`,
    )
  }
  lines.push("")
  return lines
}
export function findingsSection(data: AuditReportData): string[] {
  const lines: string[] = []
  lines.push("## Confirmed findings")
  lines.push("")
  if (data.confirmed.length === 0) {
    lines.push("None.")
  } else {
    for (const finding of data.confirmed.slice(0, 60)) lines.push(findingLine(finding))
    if (data.confirmed.length > 60) lines.push(`- … ${data.confirmed.length - 60} more confirmed finding(s)`)
  }
  lines.push("")
  lines.push("## Hypothesis findings")
  lines.push("")
  if (data.hypothesis.length === 0) {
    lines.push("None.")
  } else {
    lines.push(`${data.hypothesis.length} finding(s) need evidence before they can gate a merge. Top rules:`)
    lines.push("")
    for (const row of ruleRows(data.hypothesis).slice(0, 15)) {
      lines.push(`- \`${row.ruleId}\`: ${row.count}`)
    }
  }
  lines.push("")
  lines.push("## Unchecked zones")
  lines.push("")
  lines.push(`Unchecked zones: **${data.unchecked.length}**`)
  if (data.unchecked.length === 0) {
    lines.push("None — every detected language had a rule or a semantic pass.")
  } else {
    for (const zone of data.unchecked) lines.push(`- ${zone.subsystem} (${zone.language}): ${zone.reason}`)
  }
  lines.push("")
  return lines
}
export function coverageSection(data: AuditReportData): string[] {
  const lines: string[] = []
  lines.push(...renderRequirementsSection(data))
  lines.push(...renderRoutingSection(data))
  lines.push(...renderReviewSection(data))
  return lines
}
