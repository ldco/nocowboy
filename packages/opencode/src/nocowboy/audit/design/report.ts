/**
 * The `## Design & Styles` report section.
 *
 * One row per design zone with its status and finding count, then every
 * unchecked/manual zone and every snapshot without an artifact, named. The
 * gate column is a domain fact: it says whether a zone carries a rule that is
 * FP=0 on the clean fixture, not whether the shared merge gate will block.
 *
 * Pure: aggregation and formatting only.
 */

import type { DesignResult } from "./types"

export function renderDesignSection(result: DesignResult | undefined): string[] {
  const lines = ["## Design & Styles", ""]
  if (!result) {
    lines.push("Not run: the audit workflow did not execute the design pass.")
    return lines
  }
  const { coverage } = result
  const manual = coverage.entries.filter((entry) => entry.status === "manual")
  const unchecked = coverage.entries.filter((entry) => entry.status === "unchecked")
  const checked = coverage.entries.filter((entry) => entry.status === "checked")
  const empty = coverage.entries.filter((entry) => entry.status === "empty")
  const compared = coverage.entries.find((entry) => entry.id === "visual-regression")?.files ?? 0

  lines.push(
    `${coverage.findings} finding(s) across ${coverage.entries.length} zone(s) ` +
      `(${checked.length} checked, ${empty.length} empty, ${unchecked.length} unchecked, ${manual.length} manual); ` +
      `${compared} snapshot(s) compared, ${coverage.uncoveredVisuals.length} without an artifact.`,
  )
  lines.push("")
  lines.push("| zone | status | checks | files | findings |")
  lines.push("| --- | --- | ---: | ---: | ---: |")
  for (const entry of coverage.entries) {
    lines.push(`| \`${entry.id}\` | ${entry.status} | ${entry.checks.length} | ${entry.files} | ${entry.findings} |`)
  }
  lines.push("")

  if (unchecked.length === 0) {
    lines.push("Unchecked zones: none")
  } else {
    lines.push("Unchecked zones (not clean):")
    for (const entry of unchecked) lines.push(`- \`${entry.id}\` — ${entry.title}: ${entry.reason ?? "not checked"}`)
  }
  lines.push("")

  if (manual.length === 0) {
    lines.push("Attestation required: none")
  } else {
    lines.push("Attestation required (manual, not auto-checked):")
    for (const entry of manual) lines.push(`- \`${entry.id}\` — ${entry.title}: ${entry.reason ?? "manual control"}`)
  }
  lines.push("")

  if (coverage.uncoveredVisuals.length === 0) {
    lines.push("Screenshots without an artifact: none")
  } else {
    lines.push("Screenshots without an artifact (unchecked, not clean):")
    for (const entry of coverage.uncoveredVisuals) {
      lines.push(`- \`${entry.id}\` (${entry.path}): ${entry.reason}`)
    }
  }
  lines.push("")

  const unread = result.unread ?? []
  if (unread.length === 0) {
    lines.push("Stylesheets not read: none")
  } else {
    lines.push("Stylesheets not read (unchecked, not clean):")
    for (const entry of unread) {
      lines.push(`- ${entry.reason} (${entry.files} file(s)): ${entry.examples.join(", ")}`)
    }
  }
  lines.push("")

  const excluded = result.excluded ?? []
  if (excluded.length > 0) {
    lines.push("Excluded by the shared asset scope policy (fixture/generated/backlog):")
    for (const entry of excluded) {
      lines.push(`- ${entry.reason} (${entry.files} file(s)): ${entry.examples.join(", ")}`)
    }
    lines.push("")
  }

  if (result.blocking.length === 0) {
    lines.push("Blocking: none (no rule has proven zero false positives)")
  } else {
    lines.push(
      `Blocking (clean-corpus FP=0, proven by tests): ${[...new Set(result.blocking)]
        .map((id) => `\`${id}\``)
        .join(", ")}`,
    )
  }
  return lines
}
