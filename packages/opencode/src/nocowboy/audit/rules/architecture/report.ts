/**
 * RISE report section.
 *
 * The section is self-contained: it names every pillar with the checks and
 * corpus cases that back it, and every detected artifact profile with its
 * status. A status is never a guess — `checked` means a check executed,
 * `unchecked` names the missing adapter or mode, and `empty` means nothing
 * matched the scope. The word "compliant" is deliberately absent: this renderer
 * has no evidence strong enough to claim it.
 *
 * Pure: formatting only.
 */

import type { AuditFinding } from "../../finding"
import { renderFindingDetail } from "../../report"
import { RISE_PROFILES } from "../../stacks/profiles"
import { renderStackSection } from "../../stacks/report"
import type { RiseAnalysis } from "./types"

function findingCount(findings: readonly AuditFinding[], checks: readonly string[]): number {
  const set = new Set(checks)
  return findings.filter((finding) => set.has(finding.ruleId)).length
}

function statusCounts(entries: ReadonlyArray<{ status: string }>): string {
  const checked = entries.filter((entry) => entry.status === "checked").length
  const empty = entries.filter((entry) => entry.status === "empty").length
  const unchecked = entries.filter((entry) => entry.status === "unchecked").length
  return `${checked} checked, ${empty} empty, ${unchecked} unchecked`
}

function instantiatesOf(id: string): string {
  return RISE_PROFILES.find((profile) => profile.id === id)?.instantiates ?? "unknown"
}

/** Render the `## RISE architecture` section. */
export function renderRiseSection(analysis: RiseAnalysis, maxFindings = 40): string[] {
  const lines = ["## RISE architecture", ""]
  lines.push(
    `pillars: ${statusCounts(analysis.pillars)}; findings: ${analysis.findings.length} across ${analysis.files} source file(s).`,
  )
  lines.push("")
  lines.push("| pillar | property | checks | corpus | findings | status |")
  lines.push("| --- | --- | ---: | ---: | ---: | --- |")
  for (const pillar of analysis.pillars) {
    lines.push(
      `| \`${pillar.id}\` | ${pillar.title} | ${pillar.checks.length} | ${pillar.corpus.length} | ${pillar.findings} | ${pillar.status} |`,
    )
  }
  const uncheckedPillars = analysis.pillars.filter((pillar) => pillar.status !== "checked")
  if (uncheckedPillars.length > 0) {
    lines.push("")
    lines.push("Pillars without a completed check:")
    for (const pillar of uncheckedPillars) {
      lines.push(`- \`${pillar.id}\` (${pillar.status}): ${pillar.reason ?? "no check executed"}`)
    }
  }

  lines.push("")
  lines.push("Artifact profiles (profile checks are never universal):")
  lines.push("")
  lines.push("| profile | instantiates | checks | files | findings | status |")
  lines.push("| --- | --- | ---: | ---: | ---: | --- |")
  for (const profile of analysis.profiles) {
    lines.push(
      `| \`${profile.id}\` | ${instantiatesOf(profile.id)} | ${profile.checks.length} | ${profile.files} | ${profile.findings} | ${profile.status} |`,
    )
  }
  const uncheckedProfiles = analysis.profiles.filter(
    (profile) => profile.status === "unchecked" && profile.reason !== undefined,
  )
  if (uncheckedProfiles.length > 0) {
    lines.push("")
    lines.push("Profiles that are not checked:")
    for (const profile of uncheckedProfiles) {
      lines.push(`- \`${profile.id}\`: ${profile.reason}`)
    }
  }
  lines.push("")
  lines.push(...renderStackSection(analysis.stacks))
  lines.push("Enforcement: advisory. A RISE rule gates a merge only after a clean-corpus case proves zero false positives; no rule in this domain is blocking yet.")
  lines.push("")
  lines.push(`Findings (${analysis.findings.length}):`)
  if (analysis.findings.length === 0) {
    lines.push("none")
  } else {
    const visible = analysis.findings.slice(0, maxFindings)
    for (const finding of visible) {
      for (const line of renderFindingDetail(finding)) lines.push(`  ${line}`)
    }
    if (analysis.findings.length > visible.length) {
      lines.push(`  … ${analysis.findings.length - visible.length} more finding(s)`)
    }
  }
  return lines
}

/** One-line summary for a CLI/TUI tool part. */
export function renderRiseSummary(analysis: RiseAnalysis): string {
  const counted = analysis.pillars.reduce((sum, pillar) => sum + findingCount(analysis.findings, pillar.checks), 0)
  const stacks = analysis.stacks.filter((entry) => entry.status === "checked").length
  return `rise: ${analysis.pillars.length} pillar(s), ${analysis.profiles.filter((profile) => profile.status === "checked").length} profile(s) checked, ${stacks} stack(s) checked, ${analysis.findings.length} finding(s) (${counted} pillar assignments)`
}
