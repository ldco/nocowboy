/**
 * Baseline comparison: the no-grow rule in one place.
 *
 * A baseline entry names a defect the tree already had. The entry also records
 * how big that defect was, because the stable id cannot: `session/prompt.ts` kept
 * its id while growing past 5000 lines. Comparison is therefore by id AND value —
 * equal or smaller is accepted, larger is a regression.
 */

import { dedupeFindings, type AuditFinding } from "./finding"
import type { AuditBaseline, AuditBaselineEntry } from "./baseline-types"
import { isBaselineFinding } from "./finding-contract"

export interface BaselineCompareOptions {
  /**
   * Whether a baseline path is present in the scanned tree. When supplied, a
   * missing id whose file is absent is reported as `unseen` instead of
   * `fixed`: a linked worktree lacking ignored sources must not look like it
   * fixed them.
   */
  present?: (path: string) => boolean
  /**
   * The files this run actually examined. When supplied, a baseline entry whose
   * path is outside the run's scope is `outOfScope`, never `fixed`: a diff run
   * sees only the changed files and their graph zone, so comparing it against
   * the whole baseline would claim every untouched defect was repaired.
   */
  inScope?: (path: string) => boolean
}

export interface BaselineComparison {
  /** Findings whose id is absent from the baseline. */
  newFindings: AuditFinding[]
  /** Findings already accepted by the baseline. */
  legacyFindings: AuditFinding[]
  /** Baseline ids that no longer occur and whose file is present (or unknown). */
  fixed: string[]
  /** Baseline ids absent only because their file is absent from the scanned tree. */
  unseen: string[]
  /** Baseline ids the run did not examine (diff scope); neither fixed nor new. */
  outOfScope: string[]
  /** True when the run introduced no new finding. */
  ok: boolean
}

/**
 * Whether a measured finding grew past the number the baseline accepted.
 *
 * The stable id deliberately excludes the magnitude, so an accepted file keeps
 * its id forever. Without this comparison the baseline is a permanent exemption:
 * `session/prompt.ts` grew past 5000 lines with an unchanged id and every gate
 * stayed green. A metric-bearing finding whose entry carries no number is a
 * regression too: the entry predates measurement and must be rebuilt before it
 * can accept anything.
 */
function grew(finding: AuditFinding, entry: AuditBaselineEntry): boolean {
  if (finding.value === undefined) return false
  if (entry.value === undefined) return true
  return finding.value > entry.value
}

/** Report only findings a baseline does not already accept. */
export function compareFindings(
  findings: readonly AuditFinding[],
  baseline: AuditBaseline,
  options: BaselineCompareOptions = {},
): BaselineComparison {
  // Coverage findings are report-only; comparing them with the defect baseline
  // would report the policy itself as new work on every run.
  const current = dedupeFindings(findings.filter(isBaselineFinding))
  const known = new Map(baseline.findings.map((entry) => [entry.id, entry]))
  const newFindings: AuditFinding[] = []
  const legacyFindings: AuditFinding[] = []
  for (const finding of current) {
    const entry = known.get(finding.id)
    if (!entry || grew(finding, entry)) {
      newFindings.push(finding)
      continue
    }
    legacyFindings.push(finding)
  }
  const currentIds = new Set(current.map((finding) => finding.id))
  const fixed: string[] = []
  const unseen: string[] = []
  const outOfScope: string[] = []
  for (const entry of baseline.findings) {
    if (currentIds.has(entry.id)) continue
    if (options.inScope && !options.inScope(entry.path)) outOfScope.push(entry.id)
    else if (options.present && !options.present(entry.path)) unseen.push(entry.id)
    else fixed.push(entry.id)
  }
  fixed.sort()
  unseen.sort()
  outOfScope.sort()
  return {
    newFindings,
    legacyFindings,
    fixed,
    unseen,
    outOfScope,
    ok: newFindings.length === 0,
  }
}
