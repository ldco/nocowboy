// Titles, layer names and the compact row builders the report tables use.

import { compareCodepoints, markdownCell } from "../../markdown"
import type { AuditFinding } from "../../finding"
import type { AuditReportData, AuditReportVariant } from "../types/data"

export function ruleRows(
  findings: readonly AuditFinding[],
): Array<{ ruleId: string; count: number; confirmed: number }> {
  const rows = new Map<string, { ruleId: string; count: number; confirmed: number }>()
  for (const finding of findings) {
    const row = rows.get(finding.ruleId) ?? { ruleId: finding.ruleId, count: 0, confirmed: 0 }
    row.count += 1
    if (finding.confidence === "confirmed") row.confirmed += 1
    rows.set(finding.ruleId, row)
  }
  return [...rows.values()].sort(
    (left, right) => right.count - left.count || compareCodepoints(left.ruleId, right.ruleId),
  )
}
/**
 * Domain of a rule: the first path segment of its id. `graph/dead-exports` is
 * the `graph` domain, `language/typescript/ts-throw-literal` is `language`.
 * This groups findings by detector family, which is what a reader wants after
 * the per-language and per-rule views.
 */
export function ruleDomain(ruleId: string): string {
  const slash = ruleId.indexOf("/")
  return slash === -1 ? ruleId : ruleId.slice(0, slash)
}
export function domainRows(
  findings: readonly AuditFinding[],
): Array<{ domain: string; count: number; confirmed: number }> {
  const rows = new Map<string, { domain: string; count: number; confirmed: number }>()
  for (const finding of findings) {
    const domain = ruleDomain(finding.ruleId)
    const row = rows.get(domain) ?? { domain, count: 0, confirmed: 0 }
    row.count += 1
    if (finding.confidence === "confirmed") row.confirmed += 1
    rows.set(domain, row)
  }
  return [...rows.values()].sort(
    (left, right) => right.count - left.count || compareCodepoints(left.domain, right.domain),
  )
}
export function findingLine(finding: AuditFinding): string {
  return `- \`${finding.path}:${finding.line}\` **${finding.ruleId}** — ${markdownCell(finding.message)}`
}
export function reportTitle(data: AuditReportData): string {
  return reportTitleFor(data.variant, data.version)
}
/**
 * The one title each artifact kind renders.
 *
 * Exported for the release acceptance: it must prove the project and completion
 * reports are distinguishable documents by calling the renderer's own function,
 * not by restating the string in a second place. The acceptance check fails when
 * the two titles become equal.
 */
export function reportTitleFor(variant: AuditReportVariant, version: string): string {
  if (variant === "release") return `# NoCowboy ${version} — self-application audit`
  if (variant === "completion") return `# NoCowboy ${version} — completion audit report`
  return `# NoCowboy ${version} — project audit report`
}
export function layerLabel(data: AuditReportData): string {
  if (data.layer === "completion-audit") return "completion-audit — scan + aggregated review verdicts (0 LLM)"
  if (data.layer === "release") {
    return data.agent
      ? "release audit — scan + agent audit + verification"
      : "release audit — scan only, no agent pass; the agent section says so"
  }
  // The header must not claim an agent pass the artifact does not contain: a
  // scan-only run is exactly that, and the agent section repeats it.
  return data.agent ? "project-audit — agent audit + scan" : "project-audit — scan only (no agent pass)"
}
