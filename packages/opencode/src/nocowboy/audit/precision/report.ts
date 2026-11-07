/**
 * Precision report.
 *
 * One row per `(language, ruleId)`: how often it fired on the corpus, how many
 * of those hits were confirmed by a defect case, and how many were false
 * positives on a clean case. A blocking rule with a single false hit loses its
 * blocking status — the rule is still reported, but as a hypothesis, never as a
 * merge gate. That asymmetry is the whole point: one false critical costs more
 * trust than ten misses.
 *
 * Pure: classification and rendering only.
 */

import type { AuditFinding } from "../finding"
import { BLOCKING_RULE_POLICY, ruleLabel, type BlockingRuleSpec } from "./policy"
import type { CorpusCase } from "./corpus"
import type { CorpusScan } from "./scan"

export type RulePosture = "blocking" | "hypothesis" | "coverage"

export interface RulePrecision {
  language: string
  ruleId: string
  label: string
  /** Findings produced on the corpus (confirmed + false). */
  hits: number
  /** Hits on a defect case that declares this rule. */
  confirmed: number
  /** Hits on a clean case, or on a defect case that did not declare the rule. */
  false: number
  /** `false / hits`; 0 when the rule never fired. */
  fpRate: number
  /**
   * Effective posture after the corpus verdict: `blocking` for a declared rule
   * with no false hits, `hypothesis` for a declared rule that lost blocking to a
   * false hit, `coverage` for a rule that was never declared blocking.
   */
  posture: RulePosture
  /** False positives allowed before the rule loses blocking status. */
  fpBudget: number
  /** True when the rule may gate a merge after the corpus verdict. */
  blocking: boolean
  /** True when the rule was declared blocking but lost it to a false hit. */
  downgraded: boolean
}

export interface PrecisionReport {
  cases: number
  cleanCases: number
  defectCases: number
  findings: number
  confirmed: number
  false: number
  rules: RulePrecision[]
  /** No false positive anywhere on the corpus. */
  ok: boolean
  /** `language/ruleId` labels that lost blocking status. */
  downgraded: string[]
}

interface PrecisionOptions {
  policy?: readonly BlockingRuleSpec[]
}

function key(language: string, ruleId: string): string {
  return `${language.trim().toLowerCase()}\u0000${ruleId.trim()}`
}

function policyFor(
  policy: readonly BlockingRuleSpec[],
  language: string,
  ruleId: string,
): BlockingRuleSpec | undefined {
  return (
    policy.find((entry) => entry.language === language && entry.ruleId === ruleId) ??
    policy.find((entry) => entry.language === "any" && entry.ruleId === ruleId)
  )
}

/**
 * Classify every corpus finding and aggregate per rule.
 *
 * A defect case confirms only the rules it declares; anything else it triggers
 * is over-reach and counted as false. A clean case confirms nothing.
 */
export function buildPrecisionReport(
  scan: CorpusScan,
  options: PrecisionOptions = {},
): PrecisionReport {
  const policy = options.policy ?? BLOCKING_RULE_POLICY
  const cases = new Map(scan.cases.map((entry) => [entry.id, entry]))
  const aggregates = new Map<string, { language: string; ruleId: string; hits: number; confirmed: number; false: number }>()

  for (const entry of scan.findings) {
    const corpusCase = cases.get(entry.caseId)
    if (!corpusCase) continue
    // A language-independent policy rule aggregates under `any` even though the
    // adapter reports the language it read; otherwise the zero-hit policy row
    // and the real findings would split into two rows.
    const language = policyFor(policy, entry.finding.language, entry.finding.ruleId)?.language ?? entry.finding.language
    const aggregateKey = key(language, entry.finding.ruleId)
    const aggregate =
      aggregates.get(aggregateKey) ??
      { language, ruleId: entry.finding.ruleId, hits: 0, confirmed: 0, false: 0 }
    aggregate.hits += 1
    const expected =
      corpusCase.verdict === "defect" && (corpusCase.expectedRules ?? []).includes(entry.finding.ruleId)
    if (expected) aggregate.confirmed += 1
    else aggregate.false += 1
    aggregates.set(aggregateKey, aggregate)
  }

  // A policy rule that never fired is still a row: silence is the proof.
  for (const spec of policy) {
    const aggregateKey = key(spec.language, spec.ruleId)
    if (!aggregates.has(aggregateKey)) {
      aggregates.set(aggregateKey, { language: spec.language, ruleId: spec.ruleId, hits: 0, confirmed: 0, false: 0 })
    }
  }

  const rules: RulePrecision[] = [...aggregates.values()]
    .map((aggregate) => {
      const spec = policyFor(policy, aggregate.language, aggregate.ruleId)
      const fpBudget = spec?.fpBudget ?? 0
      const downgraded = Boolean(spec) && aggregate.false > fpBudget
      const posture: RulePosture = !spec ? "coverage" : downgraded ? "hypothesis" : "blocking"
      return {
        language: aggregate.language,
        ruleId: aggregate.ruleId,
        label: ruleLabel(aggregate.language, aggregate.ruleId),
        hits: aggregate.hits,
        confirmed: aggregate.confirmed,
        false: aggregate.false,
        fpRate: aggregate.hits === 0 ? 0 : aggregate.false / aggregate.hits,
        posture,
        fpBudget,
        blocking: Boolean(spec) && !downgraded,
        downgraded,
      }
    })
    .sort((left, right) => left.label.localeCompare(right.label))

  const findings = scan.findings.length
  const confirmed = rules.reduce((sum, rule) => sum + rule.confirmed, 0)
  const falsePositives = rules.reduce((sum, rule) => sum + rule.false, 0)
  return {
    cases: scan.cases.length,
    cleanCases: scan.cases.filter((entry) => entry.verdict === "clean").length,
    defectCases: scan.cases.filter((entry) => entry.verdict === "defect").length,
    findings,
    confirmed,
    false: falsePositives,
    rules,
    ok: falsePositives === 0,
    downgraded: rules.filter((rule) => rule.downgraded).map((rule) => rule.label),
  }
}

/** Machine-readable payload for CI and dashboards. Stable field order. */
export function toPrecisionJson(report: PrecisionReport): Record<string, unknown> {
  return {
    cases: report.cases,
    cleanCases: report.cleanCases,
    defectCases: report.defectCases,
    findings: report.findings,
    confirmed: report.confirmed,
    false: report.false,
    ok: report.ok,
    downgraded: report.downgraded,
    rules: report.rules.map((rule) => ({
      language: rule.language,
      ruleId: rule.ruleId,
      hits: rule.hits,
      confirmed: rule.confirmed,
      false: rule.false,
      fpRate: rule.fpRate,
      posture: rule.posture,
      fpBudget: rule.fpBudget,
      blocking: rule.blocking,
      downgraded: rule.downgraded,
    })),
  }
}

/** Aligned text table plus a one-line verdict. */
export function renderPrecisionText(report: PrecisionReport): string {
  const header = ["rule", "hits", "confirmed", "false", "posture"]
  const rows = report.rules.map((rule) => [
    rule.label,
    String(rule.hits),
    String(rule.confirmed),
    String(rule.false),
    rule.downgraded ? "hypothesis (downgraded)" : rule.posture,
  ])
  const all = [header, ...rows]
  const widths = header.map((_, column) => Math.max(...all.map((row) => row[column].length)))
  const table = all
    .map((row) => row.map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column]))).join("  "))
    .join("\n")
  const lines = [
    `precision corpus: ${report.cases} case(s) (${report.cleanCases} clean, ${report.defectCases} defect)`,
    `findings: ${report.findings} (${report.confirmed} confirmed, ${report.false} false)`,
    "",
    table,
    "",
    report.ok ? "result: OK (no false positives)" : `result: FAIL (${report.false} false positive(s))`,
  ]
  if (report.downgraded.length > 0) {
    lines.push(`downgraded to hypothesis (do not block): ${report.downgraded.join(", ")}`)
  }
  return lines.join("\n")
}
