/**
 * Code-quality report section.
 *
 * The section is built from the category catalog and the findings the scan
 * produced, so a category's line cannot claim a check the catalog does not
 * name. A category is `blocking` only when one of its checks is a clean-corpus
 * precision rule that has not been downgraded; the gate column is therefore a
 * fact, not an aspiration.
 *
 * Pure: formatting and aggregation only.
 */

import type { AuditFinding } from "../finding"
import type { PrecisionReport } from "../precision/report"
import {
  CODE_QUALITY_CATEGORIES,
  categoryForRule,
  checkMatchesRule,
  type CodeQualityCategoryId,
  type CodeQualityUnchecked,
} from "./code-quality"

interface CodeQualityCategoryReport {
  id: CodeQualityCategoryId
  title: string
  checks: readonly string[]
  corpus: readonly string[]
  findings: number
  confirmed: number
  /** True when a check of this category is a non-downgraded blocking rule. */
  blocking: boolean
}

export interface CodeQualityReport {
  categories: CodeQualityCategoryReport[]
  /** Findings that belong to a code-quality category. */
  findings: number
  confirmed: number
  unchecked: readonly CodeQualityUnchecked[]
}

interface CodeQualityReportOptions {
  unchecked?: readonly CodeQualityUnchecked[]
  /** Clean-corpus verdict; without it every category is advisory. */
  precision?: PrecisionReport
}

function categoryBlocking(categoryId: CodeQualityCategoryId, precision: PrecisionReport | undefined): boolean {
  if (!precision) return false
  return precision.rules.some(
    (rule) =>
      rule.blocking &&
      categoryForRule(rule.ruleId) === categoryId &&
      CODE_QUALITY_CATEGORIES.some(
        (category) =>
          category.id === categoryId && category.checks.some((check) => checkMatchesRule(check, rule.ruleId)),
      ),
  )
}

/**
 * Aggregate findings into the seven categories. A finding outside the catalog
 * is ignored: the section reports the code-quality domain, not every rule the
 * audit knows.
 */
export function buildCodeQualityReport(
  findings: readonly AuditFinding[],
  options: CodeQualityReportOptions = {},
): CodeQualityReport {
  const counts = new Map<CodeQualityCategoryId, { findings: number; confirmed: number }>()
  for (const finding of findings) {
    const category = categoryForRule(finding.ruleId)
    if (!category) continue
    const entry = counts.get(category) ?? { findings: 0, confirmed: 0 }
    entry.findings += 1
    if (finding.confidence === "confirmed") entry.confirmed += 1
    counts.set(category, entry)
  }
  const categories: CodeQualityCategoryReport[] = CODE_QUALITY_CATEGORIES.map((category) => {
    const entry = counts.get(category.id) ?? { findings: 0, confirmed: 0 }
    return {
      id: category.id,
      title: category.title,
      checks: category.checks,
      corpus: category.corpus,
      findings: entry.findings,
      confirmed: entry.confirmed,
      blocking: categoryBlocking(category.id, options.precision),
    }
  })
  const total = categories.reduce((sum, category) => sum + category.findings, 0)
  const confirmed = categories.reduce((sum, category) => sum + category.confirmed, 0)
  return {
    categories,
    findings: total,
    confirmed,
    unchecked: [...(options.unchecked ?? [])].sort(
      (left, right) => left.language.localeCompare(right.language) || left.reason.localeCompare(right.reason),
    ),
  }
}

/** Render the `## Code quality` section; a missing run is stated, never omitted. */
export function renderCodeQualitySection(report: CodeQualityReport | undefined): string[] {
  const lines = ["## Code quality", ""]
  if (!report) {
    lines.push("Not run: the audit workflow did not execute the code-quality pass.")
    return lines
  }
  lines.push(
    `${report.findings} finding(s) across ${report.categories.length} categor${report.categories.length === 1 ? "y" : "ies"}; ${report.unchecked.length} unchecked language(s).`,
  )
  lines.push("")
  lines.push("| category | checks | corpus | findings | confirmed | gate |")
  lines.push("| --- | ---: | ---: | ---: | ---: | --- |")
  for (const category of report.categories) {
    lines.push(
      `| \`${category.id}\` | ${category.checks.length} | ${category.corpus.length} | ${category.findings} | ${category.confirmed} | ${category.blocking ? "blocking" : "advisory"} |`,
    )
  }
  lines.push("")
  if (report.unchecked.length === 0) {
    lines.push("Unchecked languages: none")
  } else {
    lines.push("Unchecked languages:")
    for (const entry of report.unchecked) {
      lines.push(`- \`${entry.language}\` — ${entry.files} file(s): ${entry.reason}`)
    }
  }
  return lines
}
