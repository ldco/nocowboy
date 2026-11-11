/**
 * Legal report section.
 *
 * The section is split in two by construction:
 *
 *   - `Code/config` — findings the audit proved from code, configuration or
 *     documentation, each with its 152-ФЗ article and `file:line` evidence;
 *   - `Requires lawyer/DPO` — manual controls, `unchecked` until an attestation
 *     is supplied. A control is never rendered as clean.
 *
 * The disclaimer is printed first: this is a compliance checklist, not a legal
 * opinion, and a clean code section does not make processing lawful.
 *
 * Pure: formatting only.
 */

import { legalRule } from "./catalog"
import { renderFindingDetail } from "../report"
import type { LegalResult } from "./scanner"

const MAX_FINDINGS = 60

export const LEGAL_SECTION_HEADING = "## Legal (152-ФЗ)"
export const LEGAL_CODE_HEADING = "### Code/config (proved from code, config and docs)"
export const LEGAL_MANUAL_HEADING = "### Requires lawyer/DPO (attestation, never auto-clean)"

function manualLines(report: LegalResult): string[] {
  const lines: string[] = []
  lines.push(
    `${report.stats.checkedControls}/${report.controls.length} control(s) attested; ${report.stats.uncheckedControls} unchecked.`,
  )
  lines.push("")
  for (const control of report.controls) {
    if (control.status === "checked" && control.attestation) {
      lines.push(
        `- \`${control.id}\` [checked] ${control.article} — ${control.title}`,
        `  attestation: ${control.attestation.witness} / ${control.attestation.date} / ${control.attestation.reference}`,
      )
      continue
    }
    lines.push(`- \`${control.id}\` [unchecked] ${control.article} — ${control.title}`)
    if (control.reason) lines.push(`  reason: ${control.reason}`)
  }
  return lines
}

function rejectedLines(report: LegalResult): string[] {
  if (report.rejectedAttestations.length === 0) return []
  const lines = ["", "Rejected attestations (not counted as evidence):"]
  for (const rejected of report.rejectedAttestations) {
    lines.push(`- \`${rejected.controlId}\`: ${rejected.reason}`)
  }
  return lines
}

function categoryLines(report: LegalResult): string[] {
  const lines = [
    "| category | articles | code checks | manual controls | findings | awaiting attestation |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
  ]
  for (const category of report.categories) {
    lines.push(
      `| \`${category.id}\` | ${category.articles} | ${category.checks.length} | ${category.manual.length} | ${category.findings} | ${category.awaiting} |`,
    )
  }
  return lines
}

function codeLines(report: LegalResult): string[] {
  const lines: string[] = []
  const exercised = report.checks.filter((check) => check.status === "checked")
  const empty = report.checks.filter((check) => check.status === "empty")
  lines.push(`${exercised.length}/${report.checks.length} code check(s) found a file to examine in ${report.stats.files} file(s).`)
  if (empty.length > 0) {
    lines.push(`not exercised (no matching file): ${empty.map((check) => check.ruleId).join(", ")}`)
  }
  lines.push("")
  if (report.findings.length === 0) {
    lines.push("None. This is not a legal clearance: see the attestation section.")
    return lines
  }
  for (const finding of report.findings.slice(0, MAX_FINDINGS)) {
    const article = legalRule(finding.ruleId).article
    lines.push(`- \`${finding.path}:${finding.line}\` \`${finding.ruleId}\` — article: ${article}`)
    for (const detail of renderFindingDetail(finding)) lines.push(`  ${detail}`)
  }
  if (report.findings.length > MAX_FINDINGS) {
    lines.push(`- … ${report.findings.length - MAX_FINDINGS} more finding(s)`)
  }
  return lines
}

/**
 * Render the legal section. `undefined` (the pass did not run) is stated
 * explicitly rather than omitted, so a missing section cannot be read as a pass.
 */
export function renderLegalSection(report: LegalResult | undefined): string[] {
  const lines: string[] = [LEGAL_SECTION_HEADING, ""]
  if (!report) {
    lines.push("Not run: the audit workflow did not execute the 152-ФЗ legal pass.", "")
    return lines
  }
  lines.push(`> ${report.disclaimer}`, "")
  lines.push(
    `${report.stats.findings} code/config finding(s); ${report.stats.uncheckedControls} of ${report.controls.length} lawyer/DPO control(s) unchecked.`,
    "",
  )
  lines.push(...categoryLines(report), "")
  lines.push(LEGAL_CODE_HEADING, "")
  lines.push(...codeLines(report), "")
  lines.push(LEGAL_MANUAL_HEADING, "")
  lines.push(
    "Attestation input: `nocowboy audit release-report --legal-attestations <file>` or `nocowboy audit project-audit --report --legal-attestations <file>` (JSON array or `{ \"attestations\": [...] }`). Without the flag every control stays `unchecked`.",
    "",
  )
  lines.push(...manualLines(report))
  lines.push(...rejectedLines(report))
  lines.push("")
  if (report.blocking.length === 0) {
    lines.push("Blocking: none (no rule has proven zero false positives on this domain's clean corpus).")
  } else {
    lines.push(`Blocking (clean-corpus FP=0, proven by tests): ${[...new Set(report.blocking)].join(", ")}`)
  }
  lines.push(
    "Semantic share: `legal/pii-flow-review` is a hypothesis class for the semantic pass; it cannot become a confirmed finding without evidence.",
    "",
  )
  return lines
}
