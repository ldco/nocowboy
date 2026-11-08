/**
 * Dependency-audit report rendering.
 *
 * The report is a section, not a second document: it fits the existing audit
 * report shape and is rendered by the same release report when a dependency
 * audit result is supplied. Every finding row carries severity, CVE (when the
 * advisory has one) and evidence, so a reviewer never has to open a second
 * tool to see why a dependency failed.
 */

import type { AuditFinding, FindingSeverity } from "../finding"
import type { BaselineComparison } from "../baseline"
import type { CycloneDxBom } from "./sbom"
import type { Dependency, UncheckedDependencyInput } from "./types"

export interface DepsAuditReport {
  root: string
  dependencies: readonly Dependency[]
  findings: readonly AuditFinding[]
  unchecked: readonly UncheckedDependencyInput[]
  advisory: { version: string; generated: string; source: string }
  latestVersion: string
  sbom: CycloneDxBom
  /** Present only when a baseline file was configured. */
  baseline?: BaselineComparison
}

const SEVERITY_ORDER: readonly FindingSeverity[] = ["critical", "error", "warning", "info"]

function escapeCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ")
}

function evidenceValue(finding: AuditFinding, prefix: string): string | undefined {
  const marker = `${prefix}:`
  for (const item of finding.evidence) {
    if (item.startsWith(marker)) return item.slice(marker.length).trim()
  }
  return undefined
}

export interface DepsCounts {
  total: number
  direct: number
  unchecked: number
  bySeverity: Record<FindingSeverity, number>
}

export function depsCounts(report: DepsAuditReport): DepsCounts {
  const bySeverity: Record<FindingSeverity, number> = { critical: 0, error: 0, warning: 0, info: 0 }
  for (const finding of report.findings) bySeverity[finding.severity] += 1
  return {
    total: report.findings.length,
    direct: report.dependencies.filter((dependency) => dependency.direct).length,
    unchecked: report.unchecked.length,
    bySeverity,
  }
}

function severitySummary(counts: Record<FindingSeverity, number>): string {
  return SEVERITY_ORDER.map((severity) => `${severity} ${counts[severity]}`).join(", ")
}

/** Markdown section for the existing audit report. */
export function renderDepsSection(report: DepsAuditReport): string {
  const counts = depsCounts(report)
  const lines: string[] = []
  lines.push("## Dependency audit (supply chain)")
  lines.push("")
  lines.push(`- Inputs: **${report.dependencies.length}** dependency record(s) (direct ${counts.direct}), **${counts.unchecked}** unchecked`)
  lines.push(`- Advisory snapshot: \`${report.advisory.version}\` (${report.advisory.source}, ${report.advisory.generated})`)
  lines.push(`- Latest-version snapshot: \`${report.latestVersion}\``)
  lines.push(`- Findings: **${counts.total}** (${severitySummary(counts.bySeverity)})`)
  if (report.baseline) {
    lines.push(
      `- Baseline: new ${report.baseline.newFindings.length}, legacy ${report.baseline.legacyFindings.length}, fixed ${report.baseline.fixed.length}${report.baseline.ok ? "" : " — new findings block"}`,
    )
  } else {
    lines.push("- Baseline: not configured")
  }
  lines.push("")
  if (report.findings.length === 0) {
    lines.push("No dependency findings.")
    lines.push("")
  } else {
    lines.push("| severity | rule | CVE | package | evidence |")
    lines.push("| --- | --- | --- | --- | --- |")
    for (const finding of report.findings) {
      const cve = evidenceValue(finding, "cve") ?? evidenceValue(finding, "advisory") ?? "—"
      const pkg = evidenceValue(finding, "package") ?? "—"
      lines.push(
        `| ${finding.severity} | \`${escapeCell(finding.ruleId)}\` | ${escapeCell(cve)} | ${escapeCell(pkg)} | ${escapeCell(
          finding.evidence.join("; "),
        )} |`,
      )
    }
    lines.push("")
  }
  lines.push("### Unchecked dependency inputs")
  lines.push("")
  if (report.unchecked.length === 0) {
    lines.push("None. Every discovered input was parsed.")
  } else {
    for (const entry of report.unchecked) {
      const detail = entry.detail ? ` — ${entry.detail}` : ""
      lines.push(`- \`${entry.path}\` (${entry.format}): ${entry.reason}${detail}`)
    }
  }
  lines.push("")
  lines.push(`SBOM: ${report.sbom.components.length} component(s), CycloneDX ${report.sbom.specVersion}.`)
  return lines.join("\n")
}

/** Human-readable CLI output: the section plus finding detail and holes. */
export function renderDepsText(report: DepsAuditReport): string {
  const counts = depsCounts(report)
  const lines: string[] = []
  lines.push(
    `audit deps: ${counts.total} finding(s) — ${severitySummary(counts.bySeverity)}, ${report.dependencies.length} dependency record(s), ${counts.unchecked} unchecked`,
  )
  lines.push(`advisory snapshot: ${report.advisory.version} (${report.advisory.source})`)
  for (const finding of report.findings) {
    lines.push("")
    lines.push(`${finding.path}:${finding.line}  ${finding.severity.toUpperCase()}  ${finding.confidence}`)
    lines.push(`  rule: ${finding.language}/${finding.ruleId}@${finding.ruleVersion}`)
    lines.push(`  message: ${finding.message}`)
    for (const item of finding.evidence) lines.push(`  evidence: ${item}`)
  }
  if (report.unchecked.length > 0) {
    lines.push("")
    lines.push("unchecked inputs:")
    for (const entry of report.unchecked) {
      const detail = entry.detail ? ` — ${entry.detail}` : ""
      lines.push(`  ${entry.path} (${entry.format}): ${entry.reason}${detail}`)
    }
  }
  if (report.baseline) {
    lines.push("")
    lines.push(
      `baseline: new ${report.baseline.newFindings.length}, legacy ${report.baseline.legacyFindings.length}, fixed ${report.baseline.fixed.length}, ${report.baseline.ok ? "OK" : "new findings"}`,
    )
  }
  return lines.join("\n")
}

/** JSON view for `audit deps --json`. */
export function renderDepsJson(report: DepsAuditReport): string {
  return JSON.stringify(report, null, 2)
}
