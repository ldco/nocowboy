/**
 * The evidence invariant at the gate boundary.
 *
 * The verifier already refuses a confirmation with no evidence and a
 * confirmation with no completed repro or manual attestation. This module is
 * the second lock: whatever reaches a release artifact as `confirmed` is
 * re-checked here, so a producer that bypasses the verifier — a cached report, a
 * hand-written JSON file, a new detector — cannot smuggle an unproven finding
 * into a release.
 *
 * A finding violates the invariant when it claims `confirmed` and either:
 *   - has no evidence item, or
 *   - has no repro (the command/steps that reproduce it, or the attestation the
 *     verifier attached through `repro`).
 *
 * Pure: findings in, violations out.
 */

import type { AuditFinding } from "../finding"

export interface EvidenceViolation {
  findingId: string
  ruleId: string
  path: string
  line: number
  problems: string[]
}

export class EvidenceInvariantError extends Error {
  readonly violations: readonly EvidenceViolation[]

  constructor(violations: readonly EvidenceViolation[]) {
    super(
      `evidence invariant violated by ${violations.length} confirmed finding(s): ${violations
        .map((violation) => `${violation.ruleId} at ${violation.path}:${violation.line} (${violation.problems.join(", ")})`)
        .join("; ")}`,
    )
    this.name = "EvidenceInvariantError"
    this.violations = violations
  }
}

function hasEvidence(finding: AuditFinding): boolean {
  return (
    Array.isArray(finding.evidence) &&
    finding.evidence.some((item) => typeof item === "string" && item.trim() !== "")
  )
}

function hasRepro(finding: AuditFinding): boolean {
  return typeof finding.repro === "string" && finding.repro.trim() !== ""
}

/** Every confirmed finding that is not proven by evidence + repro. */
export function evidenceViolations(findings: readonly AuditFinding[]): EvidenceViolation[] {
  const violations: EvidenceViolation[] = []
  for (const finding of findings) {
    if (finding.confidence !== "confirmed") continue
    const problems: string[] = []
    if (!hasEvidence(finding)) problems.push("no evidence")
    if (!hasRepro(finding)) problems.push("no repro or attestation")
    if (problems.length === 0) continue
    violations.push({
      findingId: finding.id,
      ruleId: finding.ruleId,
      path: finding.path,
      line: finding.line,
      problems,
    })
  }
  return violations
}

/** Fail closed: a violation throws with every offender named. */
export function assertEvidenceInvariant(findings: readonly AuditFinding[]): void {
  const violations = evidenceViolations(findings)
  if (violations.length > 0) throw new EvidenceInvariantError(violations)
}
