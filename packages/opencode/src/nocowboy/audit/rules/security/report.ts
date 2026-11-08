/**
 * Security report section.
 *
 * One row per category with its status, checks, corpus evidence and findings;
 * then the unchecked areas and the human-only controls, each named. The gate
 * column is a fact: it is true only when a check in that category is on the
 * domain's clean-corpus FP=0 list.
 *
 * Pure: aggregation and formatting only.
 */

import {
  SECURITY_CATEGORIES,
  type SecurityCategoryId,
  type SecurityCategoryReport,
  type SecurityReport,
  type SecurityScanResult,
} from "./types"
import { categoryForSecurityRule } from "./detect"

/** Aggregate scan findings into per-category rows and totals. */
export function buildSecurityReport(scan: SecurityScanResult): SecurityReport {
  const counts = new Map<SecurityCategoryId, { findings: number; confirmed: number }>()
  for (const finding of scan.findings) {
    const category = categoryForSecurityRule(finding.ruleId)
    if (!category) continue
    const entry = counts.get(category) ?? { findings: 0, confirmed: 0 }
    entry.findings += 1
    if (finding.confidence === "confirmed") entry.confirmed += 1
    counts.set(category, entry)
  }
  const categories: SecurityCategoryReport[] = scan.categories.map((entry) => {
    const corpus = SECURITY_CATEGORIES.find((category) => category.id === entry.id)?.corpus ?? []
    const count = counts.get(entry.id) ?? { findings: 0, confirmed: 0 }
    return {
      ...entry,
      findings: count.findings,
      confirmed: count.confirmed,
      corpus,
      gate: entry.checks.some((check) => scan.blocking.includes(check)),
    }
  })
  return {
    categories,
    findings: categories.reduce((sum, category) => sum + category.findings, 0),
    confirmed: categories.reduce((sum, category) => sum + category.confirmed, 0),
    unchecked: scan.unchecked,
    manual: scan.manual,
    blocking: scan.blocking,
  }
}

/** Render the `## Security` section; a missing run is stated, never omitted. */
export function renderSecuritySection(report: SecurityReport | undefined): string[] {
  const lines = ["## Security", ""]
  if (!report) {
    lines.push("Not run: the audit workflow did not execute the security pass.")
    return lines
  }
  const checked = report.categories.filter((category) => category.status === "checked").length
  const empty = report.categories.filter((category) => category.status === "empty").length
  const manual = report.categories.filter((category) => category.status === "manual").length
  lines.push(
    `${report.findings} finding(s) across ${report.categories.length} categor${report.categories.length === 1 ? "y" : "ies"} ` +
      `(${checked} checked, ${empty} empty, ${manual} manual); ${report.unchecked.length} unchecked area(s).`,
  )
  lines.push("")
  lines.push("| category | status | checks | corpus | files | findings | confirmed | gate |")
  lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |")
  for (const category of report.categories) {
    lines.push(
      `| \`${category.id}\` | ${category.status} | ${category.checks.length} | ${category.corpus.length} | ${category.files} | ${category.findings} | ${category.confirmed} | ${category.gate ? "blocking" : "advisory"} |`,
    )
  }
  lines.push("")
  if (report.unchecked.length === 0) {
    lines.push("Unchecked areas: none")
  } else {
    lines.push("Unchecked areas (not auto-checked):")
    for (const entry of report.unchecked) {
      lines.push(`- \`${entry.id}\` — ${entry.title}: ${entry.reason}`)
    }
  }
  lines.push("")
  if (report.manual.length === 0) {
    lines.push("Attestation required: none")
  } else {
    lines.push("Attestation required (manual, not auto-checked):")
    for (const entry of report.manual) {
      lines.push(`- \`${entry.id}\` — ${entry.title}: ${entry.reason}`)
    }
  }
  lines.push("")
  if (report.blocking.length === 0) {
    lines.push("Blocking: none (no rule has proven zero false positives)")
  } else {
    lines.push(`Blocking (clean-corpus FP=0, proven by tests): ${[...new Set(report.blocking)].map((id) => `\`${id}\``).join(", ")}`)
  }
  return lines
}
