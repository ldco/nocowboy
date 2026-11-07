/**
 * Full audit report (`docs/audit/<date>-audit.md`).
 *
 * This is the artifact behind the TUI action and the `/audit` command: a
 * deterministic full-scope audit written where a human can read it without a
 * release. It deliberately reuses the workflow/report primitives instead of
 * duplicating the release renderer; the richer full-report renderer is a
 * sibling item and can build on `renderFullAuditReport`/`runFullAuditReport`.
 *
 * Determinism: the date is an explicit input or the last commit date (never the
 * wall clock), and the report bytes are a pure function of the workflow result.
 *
 * Cancellation safety: the report is written to a sibling temp file and renamed
 * into place only after the audit finished, so a cancelled or failed run can
 * never leave a truncated `*.md` behind.
 */

import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { groupFindingsByLanguage, type LanguageGroup } from "./report"
import type { AuditFinding } from "./finding"
import type { UncheckedZone } from "./confidence"
import { defaultGitText, resolveReportDate, type ReleaseReportDeps } from "./release-report"
import { runAuditWorkflow, type AuditWorkflowResult } from "./workflow"

export const FULL_AUDIT_DIR = join("docs", "audit")

export interface FullAuditReportOptions {
  /** Repository root to audit. */
  root: string
  /**
   * Deterministic date (`YYYY-MM-DD`). Defaults to the last commit date, then
   * `SOURCE_DATE_EPOCH`; the wall clock is never read.
   */
  date?: string
  /** Label for the audited version; omitted when the tree has no manifest. */
  version?: string
  /** Artifact path; defaults to `docs/audit/<date>-audit.md` under the root. */
  output?: string
  /** Write the artifact; defaults to true. `false` returns the markdown only. */
  write?: boolean
  /** Cancels the write. A cancelled run leaves any previous report untouched. */
  signal?: AbortSignal
  /** Progress lines for the TUI tool part / CLI sink. */
  onProgress?: (line: string) => void
}

export interface FullAuditReportDeps {
  runWorkflow?: (options: { root: string }) => Promise<AuditWorkflowResult>
  gitText?: ReleaseReportDeps["gitText"]
}

export interface FullAuditReportResult {
  ok: boolean
  cancelled: boolean
  error?: string
  path?: string
  markdown?: string
  date?: string
  /** Audit exit code: 0 clean, 1 new confirmed finding, 2 incomplete. */
  exitCode: number
  findings: number
  confirmed: number
  hypothesis: number
  unchecked: number
}

interface FullAuditReportData {
  date: string
  commit: string
  version?: string
  mode: "full"
  command: string
  exitCode: number
  incomplete: boolean
  findings: number
  confirmed: AuditFinding[]
  hypothesis: AuditFinding[]
  unchecked: UncheckedZone[]
  groups: LanguageGroup[]
  rules: Array<{ ruleId: string; count: number; confirmed: number }>
}

export function fullAuditReportPath(root: string, date: string): string {
  return join(root, FULL_AUDIT_DIR, `${date}-audit.md`)
}

function mdEscape(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n/g, " ")
}

function ruleRows(findings: readonly AuditFinding[]): FullAuditReportData["rules"] {
  const rows = new Map<string, { ruleId: string; count: number; confirmed: number }>()
  for (const finding of findings) {
    const row = rows.get(finding.ruleId) ?? { ruleId: finding.ruleId, count: 0, confirmed: 0 }
    row.count += 1
    if (finding.confidence === "confirmed") row.confirmed += 1
    rows.set(finding.ruleId, row)
  }
  return [...rows.values()].sort((left, right) => right.count - left.count || left.ruleId.localeCompare(right.ruleId))
}

/** Pure renderer: the same data always produces the same markdown bytes. */
export function renderFullAuditReport(data: FullAuditReportData): string {
  const lines: string[] = []
  lines.push(`# NoCowboy${data.version ? ` ${data.version}` : ""} — full audit`)
  lines.push("")
  lines.push(`- **Generated:** ${data.date}`)
  lines.push(`- **Commit:** \`${data.commit}\``)
  lines.push(`- **Mode:** \`${data.mode}\``)
  lines.push(`- **Result:** ${data.exitCode === 0 ? "PASS" : data.exitCode === 2 ? "INCOMPLETE" : "FAIL"} (exit ${data.exitCode})`)
  lines.push(`- **Incomplete:** ${data.incomplete ? "yes" : "no"}`)
  lines.push(`- **Reproduce:** \`${data.command}\``)
  lines.push("")
  lines.push("## Run summary")
  lines.push("")
  lines.push(
    `- Findings: **${data.findings}** (confirmed ${data.confirmed.length}, hypothesis ${data.hypothesis.length})`,
  )
  lines.push(`- Unchecked zones: **${data.unchecked.length}**`)
  lines.push("")
  lines.push("## Findings by language")
  lines.push("")
  lines.push("| language | findings |")
  lines.push("| --- | ---: |")
  for (const group of data.groups) lines.push(`| ${mdEscape(group.language)} | ${group.findings.length} |`)
  lines.push("")
  lines.push("## Findings by rule")
  lines.push("")
  lines.push("| rule | findings | confirmed |")
  lines.push("| --- | ---: | ---: |")
  for (const row of data.rules) lines.push(`| \`${mdEscape(row.ruleId)}\` | ${row.count} | ${row.confirmed} |`)
  lines.push("")
  lines.push("## Confirmed findings")
  lines.push("")
  if (data.confirmed.length === 0) {
    lines.push("None.")
  } else {
    for (const finding of data.confirmed) {
      lines.push(`- \`${finding.path}:${finding.line}\` **${finding.ruleId}** — ${mdEscape(finding.message)}`)
    }
  }
  lines.push("")
  lines.push("## Hypothesis findings")
  lines.push("")
  if (data.hypothesis.length === 0) {
    lines.push("None.")
  } else {
    for (const finding of data.hypothesis) {
      lines.push(`- \`${finding.path}:${finding.line}\` **${finding.ruleId}** — ${mdEscape(finding.message)}`)
    }
  }
  lines.push("")
  lines.push("## Unchecked zones")
  lines.push("")
  if (data.unchecked.length === 0) {
    lines.push("None — every detected language had a rule or a semantic pass.")
  } else {
    for (const zone of data.unchecked) lines.push(`- ${mdEscape(zone.subsystem)} (${mdEscape(zone.language)}): ${mdEscape(zone.reason)}`)
  }
  lines.push("")
  return lines.join("\n")
}

/**
 * Write the report atomically: a sibling temp file is renamed into place only
 * after the whole report exists. A cancel before the rename removes the temp
 * file and leaves any previous report untouched.
 */
function writeAtomic(path: string, markdown: string, signal?: AbortSignal): boolean {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  writeFileSync(temp, markdown, "utf-8")
  if (signal?.aborted) {
    rmSync(temp, { force: true })
    return false
  }
  try {
    renameSync(temp, path)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
  return true
}

export interface WriteFullAuditReportOptions {
  root: string
  /** Result of the full audit; already computed by the caller. */
  workflow: AuditWorkflowResult
  /** Deterministic date (`YYYY-MM-DD`); defaults to the last commit date. */
  date?: string
  version?: string
  output?: string
  /** Write the artifact; defaults to true. `false` returns the markdown only. */
  write?: boolean
  signal?: AbortSignal
  onProgress?: (line: string) => void
  gitText?: ReleaseReportDeps["gitText"]
}

/**
 * Render and write `docs/audit/<date>-audit.md` from an already-computed full
 * audit result. `audit full --report` uses this so it does not scan twice, and
 * the sibling full-report item can extend the renderer without touching the
 * command plumbing.
 */
export function writeFullAuditReport(options: WriteFullAuditReportOptions): FullAuditReportResult {
  const empty: FullAuditReportResult = {
    ok: false,
    cancelled: false,
    exitCode: 0,
    findings: 0,
    confirmed: 0,
    hypothesis: 0,
    unchecked: 0,
  }
  const cancelled = (): FullAuditReportResult => ({ ...empty, cancelled: true })
  if (options.signal?.aborted) return cancelled()

  let date: string
  let commit: string
  try {
    const git = options.gitText ?? defaultGitText
    date = resolveReportDate(options.root, options.date, git)
    commit = git(["rev-parse", "--short=12", "HEAD"], options.root) ?? "unknown"
  } catch (error) {
    return { ...empty, error: error instanceof Error ? error.message : String(error) }
  }

  const confirmed = options.workflow.sections.confirmed
  const hypothesis = options.workflow.sections.hypothesis
  const data: FullAuditReportData = {
    date,
    commit,
    ...(options.version?.trim() ? { version: options.version.trim() } : {}),
    mode: "full",
    command: `nocowboy audit full --report --date ${date}`,
    exitCode: options.workflow.exitCode,
    incomplete: options.workflow.incomplete,
    findings: options.workflow.findings.length,
    confirmed,
    hypothesis,
    unchecked: options.workflow.sections.unchecked,
    groups: groupFindingsByLanguage(confirmed.concat(hypothesis)),
    rules: ruleRows(confirmed.concat(hypothesis)),
  }
  const markdown = renderFullAuditReport(data)
  const path = options.output ?? fullAuditReportPath(options.root, date)
  const counts = {
    exitCode: data.exitCode,
    findings: data.findings,
    confirmed: confirmed.length,
    hypothesis: hypothesis.length,
    unchecked: data.unchecked.length,
  }

  if (options.write === false) {
    return { ...empty, ok: true, date, path, markdown, ...counts }
  }

  try {
    options.onProgress?.(`▶ write ${path}\n`)
    if (!writeAtomic(path, markdown, options.signal)) return { ...cancelled(), date }
  } catch (error) {
    return { ...empty, date, error: error instanceof Error ? error.message : String(error) }
  }
  options.onProgress?.(`report: ${path}\n`)
  return { ok: true, cancelled: false, date, path, markdown, ...counts }
}

/**
 * Run the deterministic full audit and write `docs/audit/<date>-audit.md`.
 *
 * Never throws for an expected failure: a missing deterministic date, a
 * workflow error, or a cancelled run is returned as a result so the caller can
 * render it. The previous report is never replaced by a partial one.
 */
export async function runFullAuditReport(
  options: FullAuditReportOptions,
  deps: FullAuditReportDeps = {},
): Promise<FullAuditReportResult> {
  const empty: FullAuditReportResult = {
    ok: false,
    cancelled: false,
    exitCode: 0,
    findings: 0,
    confirmed: 0,
    hypothesis: 0,
    unchecked: 0,
  }
  if (options.signal?.aborted) return { ...empty, cancelled: true }

  const runWorkflow =
    deps.runWorkflow ?? ((input: { root: string }) => runAuditWorkflow({ root: input.root, mode: "full", seenPath: null }))
  let workflow: AuditWorkflowResult
  try {
    options.onProgress?.(`▶ full audit: scanning ${options.root}\n`)
    workflow = await runWorkflow({ root: options.root })
  } catch (error) {
    return { ...empty, error: error instanceof Error ? error.message : String(error) }
  }
  if (options.signal?.aborted) return { ...empty, cancelled: true }
  options.onProgress?.(`scan: ${workflow.targets.length} file(s), ${workflow.findings.length} finding(s)\n`)

  return writeFullAuditReport({
    root: options.root,
    workflow,
    ...(options.date !== undefined ? { date: options.date } : {}),
    ...(options.version !== undefined ? { version: options.version } : {}),
    ...(options.output !== undefined ? { output: options.output } : {}),
    ...(options.write !== undefined ? { write: options.write } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    ...(deps.gitText ? { gitText: deps.gitText } : {}),
  })
}

/** Human-readable one-liner for the CLI/TUI tool part. */
export function formatFullAuditReportResult(result: FullAuditReportResult): string {
  if (result.cancelled) return "Full audit cancelled — no report was written."
  if (result.error) return `Full audit failed: ${result.error}`
  return [
    `Full audit: ${result.exitCode === 0 ? "PASS" : result.exitCode === 2 ? "INCOMPLETE" : "FAIL"} (exit ${result.exitCode})`,
    `report: ${result.path}`,
    `findings: ${result.findings} (confirmed ${result.confirmed}, hypothesis ${result.hypothesis}, unchecked ${result.unchecked})`,
  ].join("\n")
}
