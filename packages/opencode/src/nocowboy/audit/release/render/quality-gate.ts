// The audit's self-measurement: precision/recall/FPSR per scope, and the
// scopes the clean corpus could not measure.

import { markdownCell, renderMarkdownTable } from "../../markdown"
import type { ReleaseQualityGate } from "../../quality-gate"

export function qualityPercent(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`
}
export function qualityRows(rows: ReleaseQualityGate["domains"]): string[][] {
  return rows.map((row) => [
    row.target,
    `${row.cases} (${row.cleanCases}c/${row.defectCases}d)`,
    qualityPercent(row.metrics?.precision ?? null),
    qualityPercent(row.metrics?.recall ?? null),
    qualityPercent(row.metrics?.fpsr ?? null),
    row.status === "covered" ? "covered" : "**unchecked**",
  ])
}
/**
 * The audit's own quality measurement. A release artifact that claims "the
 * audit is good" without this section is an opinion; with it, the claim is a
 * measured fact — including the scopes the corpus could not measure.
 */
export function renderQualityGateSection(gate: ReleaseQualityGate | undefined): string[] {
  if (!gate) return []
  return [...qualityGateSummary(gate), ...qualityGateTables(gate), ...qualityGateGaps(gate)]
}

export function qualityGateSummary(gate: ReleaseQualityGate): string[] {
  const lines = ["## Audit quality gate (self-audit)", ""]
  lines.push(`- Status: **${gate.status.toUpperCase()}**`)
  lines.push(
    `- Targets: precision ≥ ${gate.targets.precision}, recall ≥ ${gate.targets.recall}, FPSR ≤ ${gate.targets.fpsr}`,
  )
  lines.push(
    `- Overall: **${gate.overall.cases}** case(s) — precision ${qualityPercent(gate.overall.metrics?.precision ?? null)}, recall ${qualityPercent(gate.overall.metrics?.recall ?? null)}, FPSR ${qualityPercent(gate.overall.metrics?.fpsr ?? null)}`,
  )
  const coveredDomains = gate.domains.filter((row) => row.status === "covered").length
  const coveredPacks = gate.packs.filter((row) => row.status === "covered").length
  const coveredProfiles = gate.profiles.filter((row) => row.status === "covered").length
  lines.push(
    `- Coverage: domains **${coveredDomains}/${gate.domains.length}**, StackPacks **${coveredPacks}/${gate.packs.length}**, profiles **${coveredProfiles}/${gate.profiles.length}**`,
  )
  lines.push(
    `- Evidence invariant: **${gate.evidence.checked}** confirmed finding(s) checked, **${gate.evidence.violations.length}** violation(s)`,
  )
  lines.push(
    `- Trend: previous ${gate.trend.previousId ? `\`${gate.trend.previousId}\`` : "none"}, current \`${gate.trend.currentId}\`; regressions: ${gate.trend.regressions.length + gate.trend.coverageRegressions.length}; scopes without a previous run: ${gate.trend.newScopes.length} (unchecked, not "improved")`,
  )
  lines.push("")
  return lines
}

export function qualityGateTables(gate: ReleaseQualityGate): string[] {
  const lines: string[] = []
  lines.push("### Domains")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(["domain", "cases", "precision", "recall", "FPSR", "status"], qualityRows(gate.domains), [
      "left",
      "right",
      "right",
      "right",
      "right",
      "left",
    ]),
  )
  lines.push("")
  lines.push("### StackPack corpora")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(["pack", "cases", "precision", "recall", "FPSR", "status"], qualityRows(gate.packs), [
      "left",
      "right",
      "right",
      "right",
      "right",
      "left",
    ]),
  )
  lines.push("")
  lines.push("### Profiles (RISE / PM4 / NoCowboy / mobile / Rust GUI)")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(["profile", "cases", "precision", "recall", "FPSR", "status"], qualityRows(gate.profiles), [
      "left",
      "right",
      "right",
      "right",
      "right",
      "left",
    ]),
  )
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["profile gate", "declared", "run", "failed", "not run"],
      gate.gates.map((row) => [
        row.profile,
        String(row.declared),
        String(row.run),
        String(row.failed),
        String(row.notRun),
      ]),
      ["left", "right", "right", "right", "right"],
    ),
  )
  lines.push("")
  return lines
}

export function qualityGateGaps(gate: ReleaseQualityGate): string[] {
  const lines: string[] = []
  lines.push("### Unchecked scopes (no corpus, never a pass)")
  lines.push("")
  if (gate.gaps.length === 0) {
    lines.push("None — every required domain, implemented StackPack and profile has a clean and a defect case.")
  } else {
    for (const gap of gate.gaps) lines.push(`- ${markdownCell(gap)}`)
  }
  if (gate.coverage.unimplementedPacks.length > 0) {
    lines.push("")
    lines.push(
      `Declared but unimplemented stack(s), not measurable by definition: ${gate.coverage.unimplementedPacks.map((id) => `\`${id}\``).join(", ")}.`,
    )
  }
  if (gate.skipped.length > 0) {
    lines.push("")
    lines.push("### Skipped measurements")
    lines.push("")
    for (const entry of gate.skipped) lines.push(`- ${markdownCell(entry)}`)
  }
  lines.push("")
  lines.push("### Release blocking")
  lines.push("")
  if (gate.blocking.length === 0) {
    lines.push("None.")
  } else {
    for (const problem of gate.blocking) lines.push(`- ${markdownCell(problem)}`)
  }
  lines.push("")
  return lines
  return lines
}
