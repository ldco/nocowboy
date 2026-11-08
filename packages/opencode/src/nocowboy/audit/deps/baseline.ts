/**
 * Baseline for dependency findings.
 *
 * Dependency findings are accepted debt exactly like graph/structure findings:
 * they are compared by stable id (`language + ruleId + path + symbol`), so a
 * version bump that changes the evidence does not create a second identity and
 * a moved line does not look new. The storage format is the shared audit
 * baseline, not a second schema.
 */

import {
  compareFindings,
  loadBaseline,
  saveBaseline,
  writeBaseline,
  type AuditBaseline,
  type BaselineComparison,
} from "../baseline"
import type { AuditFinding } from "../finding"

/** Repository-relative path of the tracked dependency baseline. */
export const DEPS_BASELINE_PATH = "scripts/audit-deps-baseline.json"

export function loadDepsBaseline(path: string = DEPS_BASELINE_PATH): AuditBaseline {
  return loadBaseline(path)
}

export function compareDepsFindings(
  findings: readonly AuditFinding[],
  baseline: AuditBaseline,
): BaselineComparison {
  return compareFindings(findings, baseline)
}

export function writeDepsBaseline(path: string, findings: readonly AuditFinding[]): AuditBaseline {
  return writeBaseline(path, findings)
}

export function saveDepsBaseline(path: string, baseline: AuditBaseline): AuditBaseline {
  return saveBaseline(path, baseline)
}
