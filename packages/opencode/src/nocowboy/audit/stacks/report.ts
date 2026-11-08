/**
 * Stack pack report section.
 *
 * The section is self-contained and honest: a detected pack is `checked` only
 * when its rules actually ran, a detected framework without a pack is
 * `unchecked` with the framework name, and a pack that failed conformance is
 * `unchecked` with the error. The word "clean" never appears for a stack the
 * audit could not load.
 *
 * Pure: formatting only.
 */

import type { StackPackCoverage } from "./types"

function statusCounts(coverage: readonly StackPackCoverage[]): string {
  const checked = coverage.filter((entry) => entry.status === "checked").length
  const empty = coverage.filter((entry) => entry.status === "empty").length
  const unchecked = coverage.filter((entry) => entry.status === "unchecked").length
  return `${checked} checked, ${empty} empty, ${unchecked} unchecked`
}

function md(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n/g, " ")
}

function rootLabel(root: string): string {
  return root === "" ? "." : root
}

/** Render the `## Stack packs` section. */
export function renderStackSection(coverage: readonly StackPackCoverage[]): string[] {
  const lines = ["## Stack packs", ""]
  lines.push(`stacks: ${statusCounts(coverage)}.`)
  lines.push("")
  lines.push(
    "| pack | language | frameworks | priority | package | rules | files | findings | status | evidence |",
  )
  lines.push("| --- | --- | --- | --- | --- | ---: | ---: | ---: | --- | --- |")
  for (const entry of coverage) {
    lines.push(
      `| \`${entry.id}\` | ${entry.language} | ${entry.frameworks.map(md).join(", ")} | ${entry.priority} | \`${rootLabel(entry.packageRoot)}\` | ${entry.rules.length} | ${entry.files} | ${entry.findings} | ${entry.status} | ${entry.evidence.map(md).join("; ") || "—"} |`,
    )
  }
  const withHits = coverage.filter((entry) => entry.ruleHits.length > 0)
  if (withHits.length > 0) {
    lines.push("")
    lines.push("### Framework rule evidence")
    lines.push("")
    for (const entry of withHits) {
      for (const hit of entry.ruleHits) {
        const evidence = hit.evidence.length > 0 ? hit.evidence.map(md).join("; ") : "no evidence line"
        lines.push(`- \`${hit.ruleId}\` (${entry.id}, ${hit.findings}): ${evidence}`)
      }
    }
  }
  const notChecked = coverage.filter((entry) => entry.status !== "checked")
  if (notChecked.length > 0) {
    lines.push("")
    lines.push("Stacks that are not checked:")
    for (const entry of notChecked) {
      lines.push(`- \`${entry.id}\` (${rootLabel(entry.packageRoot)}): ${entry.reason ?? entry.status}`)
    }
  }
  lines.push("")
  lines.push(
    "A StackPack is a reusable language + framework package; a ProjectProfile composes packs for one repository. A detected framework with no pack is `unchecked`, never a silent clean.",
  )
  lines.push("")
  return lines
}

/** One-line summary for a CLI/TUI tool part. */
export function renderStackSummary(coverage: readonly StackPackCoverage[]): string {
  const checked = coverage.filter((entry) => entry.status === "checked").length
  const unchecked = coverage.filter((entry) => entry.status === "unchecked").length
  const findings = coverage.reduce((sum, entry) => sum + entry.findings, 0)
  return `stacks: ${checked} checked, ${unchecked} unchecked, ${findings} finding(s)`
}
