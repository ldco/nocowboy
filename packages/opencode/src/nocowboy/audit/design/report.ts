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

function pushSection(lines: string[], heading: string, items: readonly string[], emptyLine: string): void {
  if (items.length > 0) {
    lines.push(heading)
    lines.push(...items)
  } else {
    lines.push(emptyLine)
  }
  lines.push("")
}

function pushBlocking(lines: string[], blocking: readonly string[]): void {
  if (blocking.length === 0) {
    lines.push("Blocking: none (no rule has proven zero false positives)")
    return
  }
  lines.push(
    `Blocking (clean-corpus FP=0, proven by tests): ${[...new Set(blocking)]
      .map((id) => `\`${id}\``)
      .join(", ")}`,
  )
}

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

  pushSection(
    lines,
    "Unchecked zones (not clean):",
    unchecked.map((entry) => `- \`${entry.id}\` — ${entry.title}: ${entry.reason ?? "not checked"}`),
    "Unchecked zones: none",
  )
  pushSection(
    lines,
    "Attestation required (manual, not auto-checked):",
    manual.map((entry) => `- \`${entry.id}\` — ${entry.title}: ${entry.reason ?? "manual control"}`),
    "Attestation required: none",
  )
  pushSection(
    lines,
    "Screenshots without an artifact (unchecked, not clean):",
    coverage.uncoveredVisuals.map((entry) => `- \`${entry.id}\` (${entry.path}): ${entry.reason}`),
    "Screenshots without an artifact: none",
  )
  const unread = result.unread ?? []
  pushSection(
    lines,
    "Stylesheets not read (unchecked, not clean):",
    unread.map((entry) => `- ${entry.reason} (${entry.files} file(s)): ${entry.examples.join(", ")}`),
    "Stylesheets not read: none",
  )
  const excluded = result.excluded ?? []
  if (excluded.length > 0) {
    pushSection(
      lines,
      "Excluded by the shared asset scope policy (fixture/generated/backlog):",
      excluded.map((entry) => `- ${entry.reason} (${entry.files} file(s)): ${entry.examples.join(", ")}`),
      "",
    )
  }
  pushBlocking(lines, result.blocking)
  return lines
}
