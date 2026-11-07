/**
 * Unified audit ratchet.
 *
 * The audit produces findings from several detector families (graph rules,
 * language packs, unsafe patterns, semantic claims). A reviewed baseline records
 * the legacy findings by stable id; a run blocks only on an id the baseline does
 * not already accept. Because the stable id excludes line numbers and evidence,
 * a moved defect or a richer evidence string does not look like a regression.
 *
 * The ratchet can only shrink: a new finding fails the run, a fixed finding is
 * reported as a removable baseline entry. A duplicate baseline entry is
 * rejected outright — two entries for one id would let one defect occupy two
 * slots and hide a second occurrence behind the ratchet.
 */

import { compareFindings, type AuditBaseline, type BaselineComparison } from "./baseline"
import { isGatingFinding } from "./confidence"
import { dedupeFindings, severityRank, type AuditFinding, type FindingSeverity } from "./finding"
import { AUDIT_EXIT_CLEAN, AUDIT_EXIT_FINDINGS, AUDIT_EXIT_INCOMPLETE } from "./incremental-run"

interface RatchetOptions {
  /**
   * Findings below this severity are reported but do not block. Defaults to
   * `info`: every new finding blocks.
   */
  minSeverity?: FindingSeverity
  /** The run did not check every target (budget, detector error, unknown language). */
  incomplete?: boolean
  /**
   * Optional per-finding gate, consulted only for `confirmed` findings. Returning
   * false demotes the finding from `blockers` to `belowThreshold` without hiding
   * it. The precision layer uses this to contain a rule that produced false
   * positives on the clean corpus; omitting it keeps the severity-only
   * behaviour. A hypothesis never reaches this gate: it can never block.
   */
  blocks?: (finding: AuditFinding) => boolean
  /**
   * The files this run examined. A diff run passes its targets so a baseline
   * entry outside them is reported as out-of-scope instead of "fixed" — a
   * partial scan cannot prove the untouched remainder was repaired.
   */
  inScope?: (path: string) => boolean
}

export interface RatchetResult {
  /** No blocker and no unchecked work. */
  ok: boolean
  /** 0 clean, 1 new finding, 2 incomplete run. */
  exitCode: number
  comparison: BaselineComparison
  /** New confirmed findings at or above `minSeverity` that passed `blocks`; these fail the run. */
  blockers: AuditFinding[]
  /** New confirmed findings below the threshold or gated off by `blocks`; visible but non-blocking. */
  belowThreshold: AuditFinding[]
  /** New findings that are not confirmed; they never block at any severity. */
  hypothesis: AuditFinding[]
  counts: {
    baseline: number
    current: number
    new: number
    legacy: number
    fixed: number
  }
}

/** Reject a baseline whose ids are not unique; one id must mean one accepted defect. */
export function assertBaselineIntegrity(baseline: AuditBaseline): void {
  const seen = new Set<string>()
  for (const entry of baseline.findings) {
    if (seen.has(entry.id)) {
      throw new Error(`audit baseline contains a duplicate finding id: ${entry.id}`)
    }
    seen.add(entry.id)
  }
}

/**
 * Compare a run against the tracked baseline. `ok` is true only when the run
 * introduced no blocker and checked every target it claimed to check.
 */
export function evaluateRatchet(
  findings: readonly AuditFinding[],
  baseline: AuditBaseline,
  options: RatchetOptions = {},
): RatchetResult {
  assertBaselineIntegrity(baseline)
  const current = dedupeFindings(findings)
  const comparison = compareFindings(current, baseline, options.inScope ? { inScope: options.inScope } : {})
  const threshold = severityRank(options.minSeverity ?? "info")
  const blockers: AuditFinding[] = []
  const belowThreshold: AuditFinding[] = []
  const hypothesis: AuditFinding[] = []
  for (const finding of comparison.newFindings) {
    // Confidence is the first gate: a hypothesis is reported, never ratcheted.
    if (!isGatingFinding(finding)) {
      hypothesis.push(finding)
      continue
    }
    const allowed = options.blocks ? options.blocks(finding) : true
    if (allowed && severityRank(finding.severity) >= threshold) blockers.push(finding)
    else belowThreshold.push(finding)
  }
  const incomplete = options.incomplete === true
  const exitCode = blockers.length > 0 ? AUDIT_EXIT_FINDINGS : incomplete ? AUDIT_EXIT_INCOMPLETE : AUDIT_EXIT_CLEAN
  return {
    ok: blockers.length === 0 && !incomplete,
    exitCode,
    comparison,
    blockers,
    belowThreshold,
    hypothesis,
    counts: {
      baseline: baseline.findings.length,
      current: current.length,
      new: comparison.newFindings.length,
      legacy: comparison.legacyFindings.length,
      fixed: comparison.fixed.length,
    },
  }
}

/** Short text summary for the CLI and the workflow report. */
export function renderRatchetSummary(result: RatchetResult): string {
  const lines = [
    `ratchet: ${result.counts.new} new, ${result.counts.legacy} legacy, ${result.counts.fixed} fixed, baseline ${result.counts.baseline}`,
  ]
  for (const finding of result.blockers) {
    lines.push(`  blocker: ${finding.ruleId} ${finding.path}:${finding.line} ${finding.message}`)
  }
  for (const finding of result.belowThreshold) {
    lines.push(`  non-blocking: ${finding.ruleId} ${finding.path}:${finding.line} ${finding.message}`)
  }
  for (const finding of result.hypothesis) {
    lines.push(`  hypothesis: ${finding.ruleId} ${finding.path}:${finding.line} ${finding.message}`)
  }
  if (result.comparison.fixed.length > 0) {
    lines.push(`  lower the baseline: ${result.comparison.fixed.join(", ")}`)
  }
  return lines.join("\n")
}
