// Baseline shrink and clean-corpus precision.

import { renderMarkdownTable } from "../../markdown"
import { compareCodepoints } from "../../markdown"
import type { AuditReportData } from "../types/data"

export function baselineSection(data: AuditReportData): string[] {
  const lines: string[] = []
  lines.push("## Baseline and shrink")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["detector", "before", "after", "fixed", "new", "unseen", "budget"],
      data.detectors.map((detector) => {
        const budget = detector.budget
          ? `${detector.budget.current} / ${detector.budget.target} ${detector.budget.ok ? "OK" : `OVER by ${detector.budget.excess}`}`
          : "no budget"
        return [
          `\`${detector.kind}\``,
          String(detector.before),
          String(detector.after),
          String(detector.fixed),
          String(detector.new),
          String(detector.unseen),
          budget,
        ]
      }),
      ["left", "right", "right", "right", "right", "right", "left"],
    ),
  )
  lines.push("")
  for (const detector of data.detectors) {
    const shrink = detector.shrink
    lines.push(`### ${detector.kind}`)
    lines.push("")
    lines.push(
      `- Entries: ${shrink.entries}; fixed since the reference: ${shrink.fixed.length}; notes annotated: ${shrink.annotated ? "yes" : "no"}`,
    )
    lines.push(
      `- Age: median ${shrink.ages.medianDays === undefined ? "?" : `${shrink.ages.medianDays}d`}, unknown ${shrink.ages.unknown}`,
    )
    if (shrink.topRules.length > 0) {
      lines.push(`- Top rules:`)
      for (const row of shrink.topRules) lines.push(`  - \`${row.ruleId}\`: ${row.count} — ${row.action}`)
    }
    if (shrink.fixed.length > 0) {
      lines.push(`- Fixed ids (first 40):`)
      for (const entry of shrink.fixed.slice(0, 40)) {
        lines.push(`  - \`${entry.id}\` \`${entry.ruleId}\` ${entry.path}`)
      }
      if (shrink.fixed.length > 40) lines.push(`  - … ${shrink.fixed.length - 40} more`)
    }
    lines.push("")
  }
  return lines
}
export function precisionSection(data: AuditReportData): string[] {
  const lines: string[] = []
  lines.push("## Precision (clean corpus)")
  lines.push("")
  lines.push(
    `Corpus: ${data.precision.cases} case(s) — ${data.precision.confirmed} confirmed, ${data.precision.false} false; result: ${data.precision.ok ? "OK" : "FAIL"}`,
  )
  lines.push("")
  // One row per rule: the precision pass keys by (language, ruleId), so the
  // same rule can appear twice for two corpus languages. Merge it for the
  // public table instead of printing duplicate rows.
  const precisionRows = new Map<
    string,
    { ruleId: string; hits: number; confirmed: number; false: number; posture: string; downgraded: boolean }
  >()
  for (const rule of data.precision.rules) {
    const row = precisionRows.get(rule.ruleId)
    if (row) {
      row.hits += rule.hits
      row.confirmed += rule.confirmed
      row.false += rule.false
      row.downgraded ||= rule.downgraded
    } else {
      precisionRows.set(rule.ruleId, {
        ruleId: rule.ruleId,
        hits: rule.hits,
        confirmed: rule.confirmed,
        false: rule.false,
        posture: rule.posture,
        downgraded: rule.downgraded,
      })
    }
  }
  const precisionTableRows = [...precisionRows.values()]
    .sort((left, right) => compareCodepoints(left.ruleId, right.ruleId))
    .map((rule) => {
      const fpRate = rule.hits === 0 ? 0 : rule.false / rule.hits
      return [
        `\`${rule.ruleId}\``,
        String(rule.hits),
        String(rule.confirmed),
        String(rule.false),
        `${(fpRate * 100).toFixed(1)}%`,
        rule.downgraded ? "hypothesis (downgraded)" : rule.posture,
      ]
    })
  lines.push(
    ...renderMarkdownTable(["rule", "hits", "confirmed", "false", "FP rate", "posture"], precisionTableRows, [
      "left",
      "right",
      "right",
      "right",
      "right",
      "left",
    ]),
  )
  lines.push("")
  return lines
}
