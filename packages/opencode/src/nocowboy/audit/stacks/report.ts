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

import type { RustGuiTargetRow } from "./packs/rust-gui"
import { MOBILE_STACK_IDS, type StackPackCoverage } from "./types"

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
  // Mobile evidence is rendered once, under "### Mobile"; repeating it here
  // would print every mobile finding twice.
  const withHits = coverage.filter((entry) => entry.ruleHits.length > 0 && !MOBILE_STACK_IDS.has(entry.id))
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
  lines.push(...renderMobileSection(coverage))
  // A mobile native-build hole is already rendered under "### Mobile"; this
  // list names stacks, and repeating the same row twice is noise.
  const notChecked = coverage.filter((entry) => entry.status !== "checked" && !isNativeBuildRow(entry))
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

const NATIVE_BUILD_SUFFIX = "-native-build"

/** Whether a coverage row is the native-build hole of a mobile stack. */
function isNativeBuildRow(entry: StackPackCoverage): boolean {
  return entry.id.endsWith(NATIVE_BUILD_SUFFIX)
}

/**
 * Render the mobile subsection: one row per detected Capacitor/Flutter/React
 * Native platform, the rule evidence that fired, and the native-build hole.
 *
 * Mobile is a separate artifact class, so it gets its own section instead of
 * being buried in the framework table: a reader must see, in one place, which
 * platform was inspected, what proved a defect, and that a native build without
 * an artifact is `unchecked` rather than clean.
 */
export function renderMobileSection(coverage: readonly StackPackCoverage[]): string[] {
  const mobile = coverage.filter((entry) => MOBILE_STACK_IDS.has(entry.id))
  if (mobile.length === 0) return []
  const lines = ["### Mobile", ""]
  lines.push(`mobile platforms: ${mobile.map((entry) => `\`${entry.id}\``).join(", ")}.`)
  lines.push("")
  lines.push("| platform | package | status | findings | evidence |")
  lines.push("| --- | --- | --- | ---: | --- |")
  for (const entry of mobile) {
    lines.push(
      `| \`${entry.id}\` | \`${rootLabel(entry.packageRoot)}\` | ${entry.status} | ${entry.findings} | ${entry.evidence.map(md).join("; ") || "—"} |`,
    )
  }
  const withHits = mobile.filter((entry) => entry.ruleHits.length > 0)
  if (withHits.length > 0) {
    lines.push("")
    lines.push("Mobile rule evidence:")
    for (const entry of withHits) {
      for (const hit of entry.ruleHits) {
        const evidence = hit.evidence.length > 0 ? hit.evidence.map(md).join("; ") : "no evidence line"
        lines.push(`- \`${hit.ruleId}\` (${entry.id}, ${hit.findings}): ${evidence}`)
      }
    }
  }
  const native = coverage.filter(isNativeBuildRow)
  if (native.length > 0) {
    lines.push("")
    lines.push("Native builds:")
    for (const entry of native) {
      lines.push(`- \`${entry.id}\` (${rootLabel(entry.packageRoot)}): ${entry.status} — ${entry.reason ?? "no reason recorded"}`)
    }
  }
  lines.push("")
  return lines
}

/**
 * Render the `## Rust GUI` section: the detected framework rules are already in
 * the stack section, so this section answers the question they cannot — is
 * there a shipped artifact for each target? A target with no bundle, installer,
 * CI target or signing step is `unchecked`, never clean.
 */
export function renderRustGuiSection(rows: readonly RustGuiTargetRow[]): string[] {
  const checked = rows.filter((row) => row.status === "checked").length
  const lines = ["## Rust GUI", ""]
  lines.push(`targets: ${checked} checked, ${rows.length - checked} unchecked.`)
  lines.push("")
  lines.push("| target | status | evidence |")
  lines.push("| --- | --- | --- |")
  for (const row of rows) {
    const evidence = row.evidence.map(md).join("; ") || row.reason || "—"
    lines.push(`| ${row.target} | ${row.status} | ${evidence} |`)
  }
  lines.push("")
  lines.push(
    "A target is `checked` only when the repository holds its bundle, installer, CI target or signing step. A target without a native artifact is `unchecked`, never clean.",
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
