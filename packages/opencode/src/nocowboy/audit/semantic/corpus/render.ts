/**
 * Text and JSON rendering for the semantic corpus.
 *
 * The metric block is the answer to "is the semantic pass trustworthy yet?",
 * and the promotion table is the answer to "may it block a merge?". They are
 * printed together so a green metric can never be mistaken for a promotion.
 */

import { METRIC_KEYS, type MetricKey, type MetricRatio } from "../../metrics"
import {
  promotionSummary,
  type PromotionDecision,
  type SemanticCorpusReport,
  type SemanticTrendComparison,
} from "./metrics"

const LABELS: Record<MetricKey, string> = {
  der: "defect escape rate",
  adr: "adversarial detection",
  fpsr: "false positive share",
}

function percent(ratio: MetricRatio): string {
  return ratio.value === null ? "n/a" : `${(ratio.value * 100).toFixed(1)}%`
}

function comparisonLine(comparison: SemanticTrendComparison | undefined): string[] {
  if (!comparison) return ["  trend: not persisted"]
  const lines = [`  trend: ${comparison.regressed ? `REGRESSED (${comparison.degraded.join(", ")})` : "stable or improving"}`]
  for (const key of METRIC_KEYS) {
    const item = comparison.comparisons[key]
    lines.push(
      `    ${key.toUpperCase().padEnd(4)} vs previous ${item.baseline === null ? "n/a" : `${(item.baseline * 100).toFixed(1)}%`}` +
        `  delta ${item.delta === null ? "n/a" : `${(item.delta * 100).toFixed(1)}pp`}  ${item.trend}`,
    )
  }
  return lines
}

export function renderSemanticCorpusText(
  report: SemanticCorpusReport,
  options: { comparison?: SemanticTrendComparison; decisions?: readonly PromotionDecision[] } = {},
): string {
  const lines: string[] = []
  lines.push(
    `semantic corpus: ${report.cases} case(s) — ${report.cleanCases} clean, ${report.defectCases} defect, ` +
      `${report.allChecked ? "all checked" : "UNCHECKED ZONES PRESENT"}`,
  )
  lines.push(
    `findings: ${report.findings} (${report.caughtDefects} confirmed, ` +
      `${report.falsePositives} false, ${report.falseConfirmations} false confirmation(s))`,
  )
  lines.push("")
  lines.push("metrics:")
  for (const key of METRIC_KEYS) {
    const ratio = report.metrics[key]
    lines.push(
      `  ${key.toUpperCase().padEnd(4)} ${LABELS[key].padEnd(22)} ${percent(ratio).padStart(7)}  ` +
        `(${ratio.numerator}/${ratio.denominator})`,
    )
  }
  lines.push(...comparisonLine(options.comparison))
  lines.push("")
  lines.push(
    `native gates: ${report.nativeGates.run} run (${report.nativeGates.passed} passed, ` +
      `${report.nativeGates.failed} failed), ${report.nativeGates.notRun} not run`,
  )
  lines.push("")
  lines.push("domains:")
  for (const domain of report.domains) {
    const decision = options.decisions?.find((entry) => entry.kind === "domain" && entry.target === domain.target)
    lines.push(
      `  ${domain.target.padEnd(14)} cases ${String(domain.cases).padStart(2)}  ` +
        `findings ${String(domain.findings).padStart(2)}  false ${String(domain.falsePositives).padStart(2)}  ` +
        `caught ${String(domain.caughtDefects).padStart(2)}/${domain.adversarialTotal}  ` +
        `${decision ? promotionSummary(decision) : "not evaluated"}`,
    )
  }
  lines.push("")
  lines.push("stacks:")
  for (const stack of report.stacks) {
    lines.push(
      `  ${stack.target.padEnd(22)} cases ${String(stack.cases).padStart(2)}  ` +
        `findings ${String(stack.findings).padStart(2)}  false ${String(stack.falsePositives).padStart(2)}  ` +
        `caught ${String(stack.caughtDefects).padStart(2)}/${stack.adversarialTotal}`,
    )
  }
  lines.push("")
  lines.push("rules:")
  for (const rule of report.rules) {
    const decision = options.decisions?.find((entry) => entry.kind === "rule" && entry.target === rule.target)
    lines.push(
      `  ${rule.target.padEnd(20)} false ${String(rule.falsePositives).padStart(2)}  ` +
        `caught ${String(rule.caughtDefects).padStart(2)}/${rule.adversarialTotal}  ` +
        `${decision ? promotionSummary(decision) : "not evaluated"}`,
    )
  }
  if (report.cleanConfirmations > 0) {
    lines.push("")
    lines.push(`FAIL: ${report.cleanConfirmations} confirmed finding(s) on clean cases`)
  }
  if (report.falseConfirmations > 0) {
    lines.push(`FAIL: ${report.falseConfirmations} false claim(s) were confirmed`)
  }
  lines.push("")
  lines.push(
    report.ok
      ? "result: verifier sound (no false confirmations, no confirmed finding on a clean case)"
      : "result: FAIL (verifier confirmed a false claim or a clean case produced a confirmation)",
  )
  return lines.join("\n")
}

/** Machine-readable payload for CI. Stable field order; no timestamps. */
export function toSemanticCorpusJson(
  report: SemanticCorpusReport,
  options: { comparison?: SemanticTrendComparison; decisions?: readonly PromotionDecision[] } = {},
): Record<string, unknown> {
  return {
    cases: report.cases,
    cleanCases: report.cleanCases,
    defectCases: report.defectCases,
    findings: report.findings,
    falsePositives: report.falsePositives,
    caughtDefects: report.caughtDefects,
    escapedDefects: report.escapedDefects,
    falseConfirmations: report.falseConfirmations,
    cleanConfirmations: report.cleanConfirmations,
    allChecked: report.allChecked,
    nativeGates: report.nativeGates,
    ok: report.ok,
    metrics: report.metrics,
    domains: report.domains,
    rules: report.rules,
    stacks: report.stacks,
    ...(options.comparison ? { comparison: options.comparison } : {}),
    ...(options.decisions ? { promotion: options.decisions } : {}),
  }
}
