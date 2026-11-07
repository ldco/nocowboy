/**
 * False-positive containment at the merge gate.
 *
 * A rule that produced a false positive on the corpus is still reported, but it
 * can no longer block. Two mechanisms implement that:
 *
 *   - `containFindings` rewrites those findings to `confidence: "hypothesis"`,
 *     so the report never claims proof the corpus refuted;
 *   - `createRatchetGate` returns false for the same rule, so `evaluateRatchet`
 *     demotes it to the non-blocking report and the run exits 0. `containFindings`
 *     has already lowered the confidence, so the finding is rendered in the
 *     hypothesis section; the gate is the second, independent lock.
 *
 * Containment can only ever *downgrade*. A rule absent from the precision
 * report keeps its existing severity-based gate, so this layer cannot silently
 * turn off a rule that was never measured.
 */

import type { AuditFinding } from "../finding"
import type { PrecisionReport } from "./report"

function key(language: string, ruleId: string): string {
  return `${language.trim().toLowerCase()}\u0000${ruleId.trim()}`
}

/** Rule keys with at least one false positive on the corpus. */
function downgradedRuleKeys(report: PrecisionReport): Set<string> {
  const keys = new Set<string>()
  for (const rule of report.rules) {
    if (rule.false > 0) keys.add(key(rule.language, rule.ruleId))
  }
  return keys
}

/**
 * Rewrite contained findings to `hypothesis`.
 *
 * The id, path, severity and evidence are untouched: the finding still names
 * the exact code, and a human can still act on it. Only the proof claim drops.
 */
export function containFindings(
  findings: readonly AuditFinding[],
  report: PrecisionReport,
): AuditFinding[] {
  const downgraded = downgradedRuleKeys(report)
  return findings.map((finding) => {
    const contained =
      downgraded.has(key(finding.language, finding.ruleId)) || downgraded.has(key("any", finding.ruleId))
    if (!contained || finding.confidence === "hypothesis") return finding
    return { ...finding, confidence: "hypothesis" }
  })
}

/**
 * Predicate for `evaluateRatchet`'s `blocks` option. Returns false when the
 * finding's rule is contained, true otherwise (existing behaviour).
 */
export function createRatchetGate(report: PrecisionReport): (finding: AuditFinding) => boolean {
  const downgraded = downgradedRuleKeys(report)
  return (finding) =>
    !(downgraded.has(key(finding.language, finding.ruleId)) || downgraded.has(key("any", finding.ruleId)))
}
