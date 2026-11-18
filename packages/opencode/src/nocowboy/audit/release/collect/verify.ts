// Adversarial verification of the findings named in an attestation file.

import {
  classifyVerification,
  createAttestationRunner,
  defaultVerifierConfig,
  parseAttestationFile,
  verifyFindings,
  type VerificationReport,
} from "../../verify/verifier"
import type { AuditFinding } from "../../finding"
import type { AdversarialSummary } from "../types/report"

export async function verifyAttested(
  findings: readonly AuditFinding[],
  confirmedFindings: readonly AuditFinding[],
  attestations: string | undefined,
): Promise<AdversarialSummary> {
  const missingList = (attested: ReadonlySet<string>): AdversarialSummary["missing"] =>
    confirmedFindings
      .filter((finding) => !attested.has(finding.id))
      .map((finding) => ({
        id: finding.id,
        path: finding.path,
        line: finding.line,
        ruleId: finding.ruleId,
      }))
  if (!attestations) {
    return {
      supplied: false,
      confirmedFindings: confirmedFindings.length,
      attested: 0,
      unattested: confirmedFindings.length,
      missing: missingList(new Set()),
      findings: 0,
      confirmed: 0,
      rejected: 0,
      unverified: 0,
      precision: null,
      rejectedFindings: [],
      classification: {
        confirmed: [],
        hypothesis: findings
          .filter((finding) => finding.confidence === "hypothesis")
          .map((finding) => finding.id)
          .sort(),
        unchecked: confirmedFindings.map((finding) => finding.id).sort(),
      },
      note:
        confirmedFindings.length === 0
          ? "not run: no independent verifier attestation was supplied; there are no confirmed findings to verify"
          : `not run: no independent verifier attestation was supplied (pass --attestations <file>); ${confirmedFindings.length} confirmed finding(s) have no independent verdict`,
    }
  }
  const file = parseAttestationFile(attestations)
  if (!file.detector) throw new Error("the attestation file must declare the detector identity")
  const attested = new Set(file.attestations.map((attestation) => attestation.findingId))
  const selected = findings.filter((finding) => attested.has(finding.id))
  const config = defaultVerifierConfig(file.detector)
  const report: VerificationReport = await verifyFindings({
    findings: selected,
    config,
    runner: createAttestationRunner(file.attestations),
  })
  const missing = missingList(attested)
  const attestedConfirmed = confirmedFindings.length - missing.length
  return {
    supplied: true,
    confirmedFindings: confirmedFindings.length,
    attested: attestedConfirmed,
    unattested: missing.length,
    missing,
    findings: report.totals.findings,
    confirmed: report.totals.confirmed,
    rejected: report.totals.rejected,
    unverified: report.totals.unverified,
    precision: report.precision,
    rejectedFindings: report.rejected.map((entry) => ({
      id: entry.finding.id,
      path: entry.finding.path,
      line: entry.finding.line,
      reason: entry.verdict.reason,
    })),
    classification: classifyVerification({ findings, report }),
    note:
      missing.length > 0
        ? `${missing.length} confirmed finding(s) have no independent verdict`
        : report.totals.unverified > 0
          ? `${report.totals.unverified} attested finding(s) could not be decided by the recorded verdicts`
          : "every confirmed finding received a recorded verdict",
  }
}
