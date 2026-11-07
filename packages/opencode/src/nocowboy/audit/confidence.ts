/**
 * Confidence gating.
 *
 * A finding is a hypothesis until an independent verifier proves it. This module
 * is the single policy point for that distinction:
 *
 *   - only a `confirmed` finding may block a merge (`isGatingFinding`);
 *   - only a `confirmed` finding may become a backlog ticket;
 *   - `hypothesis` findings are reported in their own section, so a guess stays
 *     visible without being treated as work;
 *   - an unchecked zone is its own section: silence is never reported as clean.
 *
 * Rejected claims have no finding at all: the verifier carries them in a
 * separate section, and they never enter any of the sections below.
 *
 * Pure: no filesystem, no engine.
 */

import type { AuditFinding } from "./finding"
import {
  groupFindingsByLanguage,
  renderCoverageFooter,
  renderFindingDetail,
  type GroupedTextOptions,
} from "./report"

/** The only confidence that may gate a merge or create a ticket. */
const GATING_CONFIDENCE = "confirmed" as const

/** True only for a proven finding. */
export function isGatingFinding(finding: AuditFinding): boolean {
  return finding.confidence === GATING_CONFIDENCE
}

/** A finding is either proven or a hypothesis; there is no third confidence. */
interface ConfidenceSplit {
  confirmed: AuditFinding[]
  hypothesis: AuditFinding[]
}

/** Partition findings by confidence without reordering either side. */
export function splitByConfidence(findings: readonly AuditFinding[]): ConfidenceSplit {
  const confirmed: AuditFinding[] = []
  const hypothesis: AuditFinding[] = []
  for (const finding of findings) {
    if (isGatingFinding(finding)) confirmed.push(finding)
    else hypothesis.push(finding)
  }
  return { confirmed, hypothesis }
}

/** Findings that may block a merge or become a ticket: confirmed only. */
export function gatingFindings(findings: readonly AuditFinding[]): AuditFinding[] {
  return findings.filter(isGatingFinding)
}

/** One audited zone the run did not examine (no rule, no pack, agent failure). */
export interface UncheckedZone {
  /** Stable zone name, e.g. the language id. */
  subsystem: string
  language: string
  /** Why the zone was not checked. */
  reason: string
}

export interface ConfidenceSections extends ConfidenceSplit {
  unchecked: UncheckedZone[]
}

/** Build the three report sections from one finding set and its coverage holes. */
export function confidenceSections(
  findings: readonly AuditFinding[],
  unchecked: readonly UncheckedZone[] = [],
): ConfidenceSections {
  return { ...splitByConfidence(findings), unchecked: [...unchecked] }
}

type ConfidenceTextOptions = GroupedTextOptions & {
  /** Override the leading summary line (the workflow reports its mode there). */
  heading?: string
}

function appendFindingSection(lines: string[], label: string, findings: readonly AuditFinding[]): void {
  lines.push("")
  lines.push(`${label} (${findings.length}):`)
  if (findings.length === 0) {
    lines.push("  none")
    return
  }
  for (const group of groupFindingsByLanguage(findings)) {
    lines.push(`  [${group.language}] ${group.findings.length} finding(s)`)
    for (const finding of group.findings) {
      for (const line of renderFindingDetail(finding)) lines.push(`    ${line}`)
    }
  }
}

/**
 * Render the three confidence sections. Language grouping stays inside each
 * section so a reader sees the proof level before the language; coverage lines
 * are shared with the grouped report so the gaps cannot diverge.
 */
export function renderConfidenceSections(
  sections: ConfidenceSections,
  options: ConfidenceTextOptions = {},
): string {
  const total = sections.confirmed.length + sections.hypothesis.length
  const heading =
    options.heading ??
    `audit: ${total} finding(s) — ${sections.confirmed.length} confirmed, ${sections.hypothesis.length} hypothesis, ${sections.unchecked.length} unchecked zone(s)`
  const lines = [heading]
  appendFindingSection(lines, "confirmed", sections.confirmed)
  appendFindingSection(lines, "hypothesis", sections.hypothesis)
  lines.push("")
  lines.push(`unchecked (${sections.unchecked.length}):`)
  if (sections.unchecked.length === 0) {
    lines.push("  none")
  } else {
    for (const zone of sections.unchecked) {
      lines.push(`  ${zone.subsystem} (${zone.language}): ${zone.reason}`)
    }
  }
  lines.push(...renderCoverageFooter(options))
  return lines.join("\n")
}
