/**
 * UI/UX report section.
 *
 * The section is self-contained: it names every category and whether it was
 * checked, lists the findings with their `file:line` evidence, states which
 * loading/empty/error screenshots are attached and which are missing, and
 * prints the manual controls that still need an attestation. A missing
 * screenshot or an unattested control is `unchecked`, never omitted and never
 * rendered as clean.
 *
 * Pure: formatting only.
 */

import { renderFindingDetail } from "../report"
import { uiRule } from "./catalog"
import type { UiResult } from "./scanner"

const MAX_FINDINGS = 80

export const UI_SECTION_HEADING = "## UI/UX and accessibility (WCAG 2.2)"
export const UI_CODE_HEADING = "### Deterministic findings (proof in source or styles)"
export const UI_SEMANTIC_HEADING = "### Semantic findings (hypothesis until verified)"
export const UI_SCREENSHOT_HEADING = "### State screenshots (loading / empty / error)"
export const UI_MANUAL_HEADING = "### Requires attestation (manual, never auto-clean)"

function categoryLines(report: UiResult): string[] {
  const lines = [
    "| category | status | checks | manual | findings |",
    "| --- | --- | ---: | ---: | ---: |",
  ]
  for (const category of report.categories) {
    lines.push(
      `| \`${category.id}\` | ${category.status} | ${category.checks.length} | ${category.manual.length} | ${category.findings} |`,
    )
  }
  return lines
}

function screenshotLines(report: UiResult): string[] {
  const lines: string[] = []
  for (const shot of report.screenshots) {
    if (shot.status === "attached") {
      lines.push(`- \`${shot.state}\`: attached — ${shot.artifacts.join(", ")}${shot.reason ? ` (${shot.reason})` : ""}`)
      continue
    }
    lines.push(`- \`${shot.state}\`: [unchecked] ${shot.reason ?? "no artifact"}`)
  }
  return lines
}

function manualLines(report: UiResult): string[] {
  const lines: string[] = []
  const checked = report.controls.filter((control) => control.status === "checked").length
  lines.push(`${checked}/${report.controls.length} control(s) attested; ${report.controls.length - checked} unchecked.`, "")
  for (const control of report.controls) {
    if (control.status === "checked" && control.attestation) {
      lines.push(
        `- \`${control.id}\` [checked] ${control.wcag} — ${control.title}`,
        `  attestation: ${control.attestation.witness} / ${control.attestation.date} / ${control.attestation.reference}`,
      )
      continue
    }
    lines.push(`- \`${control.id}\` [unchecked] ${control.wcag} — ${control.title}`)
    if (control.reason) lines.push(`  reason: ${control.reason}`)
  }
  if (report.rejectedAttestations.length > 0) {
    lines.push("", "Rejected attestations (not counted as evidence):")
    for (const rejected of report.rejectedAttestations) {
      lines.push(`- \`${rejected.controlId}\`: ${rejected.reason}`)
    }
  }
  return lines
}

function deterministicLines(report: UiResult): string[] {
  const deterministic = report.findings.filter((finding) => finding.detector !== "semantic")
  if (deterministic.length === 0) {
    return ["None. This is not a clean UI: see the unchecked zones and the attestation section."]
  }
  const lines: string[] = []
  for (const finding of deterministic.slice(0, MAX_FINDINGS)) {
    lines.push(`- \`${finding.path}:${finding.line}\` \`${finding.ruleId}\` (${finding.confidence}) — ${uiRule(finding.ruleId).wcag}`)
    for (const detail of renderFindingDetail(finding)) lines.push(`  ${detail}`)
  }
  if (deterministic.length > MAX_FINDINGS) {
    lines.push(`- … ${deterministic.length - MAX_FINDINGS} more deterministic finding(s)`)
  }
  return lines
}

function semanticLines(report: UiResult): string[] {
  const semantic = report.findings.filter((finding) => finding.detector === "semantic")
  const result = report.semantic
  if (!result) {
    return ["Not run: no model agent was injected, so copywriting and visual hierarchy are uncontrolled."]
  }
  if (!result.checked) return [`[unchecked] ${result.reason}`]
  const lines: string[] = [
    `status: ${result.status}; ${semantic.length} accepted claim(s); ${result.rejected.length} rejected by the validator.`,
  ]
  for (const finding of semantic.slice(0, MAX_FINDINGS)) {
    lines.push(`- \`${finding.path}:${finding.line}\` \`${finding.ruleId}\` — ${finding.message}`)
    for (const detail of renderFindingDetail(finding)) lines.push(`  ${detail}`)
  }
  if (semantic.length > MAX_FINDINGS) lines.push(`- … ${semantic.length - MAX_FINDINGS} more semantic finding(s)`)
  if (result.rejected.length > 0) {
    lines.push("", "Rejected claims (missing file:line, evidence or repro):")
    for (const rejected of result.rejected.slice(0, 20)) {
      lines.push(`- ${rejected.problems.join("; ")}`)
    }
  }
  return lines
}

function uncheckedLines(report: UiResult): string[] {
  if (report.unchecked.length === 0) return ["None. Every check had a file of its kind to examine."]
  const lines: string[] = []
  for (const zone of report.unchecked.slice(0, 80)) lines.push(`- \`${zone.id}\`: ${zone.reason}`)
  if (report.unchecked.length > 80) lines.push(`- … ${report.unchecked.length - 80} more unchecked zone(s)`)
  return lines
}

/**
 * Render the UI/UX section. `undefined` (the pass did not run) is stated
 * explicitly rather than omitted, so a missing section cannot be read as a pass.
 */
export function renderUiSection(report: UiResult | undefined): string[] {
  const lines: string[] = [UI_SECTION_HEADING, ""]
  if (!report) {
    lines.push("Not run: the audit workflow did not execute the UI/UX pass.", "")
    return lines
  }
  const semanticCount = report.findings.filter((finding) => finding.detector === "semantic").length
  lines.push("> Deterministic checks prove a lexical fact; semantic claims stay `hypothesis` until the verifier confirms them. A manual control is `unchecked` without an attestation.", "")
  lines.push(
    `${report.stats.findings} finding(s) (${report.stats.findings - semanticCount} deterministic, ${semanticCount} semantic); ` +
      `${report.stats.checkedCategories}/${report.categories.length} category(ies) checked; ` +
      `${report.unchecked.length} unchecked zone(s).`,
    "",
    `Files: ${report.stats.files} UI file(s) — markup ${report.stats.markup}, style ${report.stats.style}, document ${report.stats.document}, manifest ${report.stats.manifest}.`,
    "",
  )
  lines.push(...categoryLines(report), "")
  lines.push(UI_CODE_HEADING, "")
  lines.push(...deterministicLines(report), "")
  lines.push(UI_SEMANTIC_HEADING, "")
  lines.push(...semanticLines(report), "")
  lines.push(UI_SCREENSHOT_HEADING, "")
  lines.push(...screenshotLines(report), "")
  lines.push(UI_MANUAL_HEADING, "")
  lines.push(...manualLines(report), "")
  lines.push("### Unchecked zones", "")
  lines.push(...uncheckedLines(report), "")
  if (report.blocking.length === 0) {
    lines.push("Blocking: none (no UI rule has proven zero false positives on this domain's clean corpus).")
  } else {
    lines.push(`Blocking (clean-corpus FP=0, proven by tests): ${[...new Set(report.blocking)].join(", ")}`)
  }
  lines.push("")
  return lines
}
