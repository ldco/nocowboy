/**
 * Full audit report (`docs/audit/<date>-audit.md`).
 *
 * This is the artifact behind the TUI action and the `/audit` command: a
 * deterministic full-scope audit written where a human can read it without a
 * release. It does not render its own document: the release-report renderer is
 * the single renderer, so the two artifacts cannot drift. This module only
 * owns the audit-button concerns — the `docs/audit` path, the lower-context
 * reproduce command, and cancellation-safe atomic writes.
 *
 * Determinism: the date is an explicit input or the last commit date (never the
 * wall clock); the markdown is a pure function of the audit result.
 *
 * Cancellation safety: the report is rendered without touching disk, then
 * renamed into place only after the whole document exists. A cancelled run
 * removes its temp file and leaves any previous report untouched.
 */

import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  buildAuditReport,
  readReleaseVersion,
  resolveReportDate,
  writeAuditSidecars,
  type ReleaseReportDeps,
} from "./release-report"
import { runAuditWorkflow, type AuditWorkflowResult } from "./workflow"
import { parseLegalAttestationText } from "./legal/scanner"

export const FULL_AUDIT_DIR = join("docs", "audit")

export interface FullAuditReportOptions {
  /** Repository root to audit. */
  root: string
  /**
   * Deterministic date (`YYYY-MM-DD`). Defaults to the last commit date, then
   * `SOURCE_DATE_EPOCH`; the wall clock is never read.
   */
  date?: string
  /** Label for the audited version; defaults to the tree manifest, then "dev". */
  version?: string
  /** Artifact path; defaults to `docs/audit/<date>-audit.md` under the root. */
  output?: string
  /** Write the artifact; defaults to true. `false` returns the markdown only. */
  write?: boolean
  /** Independent verifier attestations for the adversarial section, as JSON text. */
  attestations?: string
  /** Git revision whose baselines are the "before" side of the shrink section. */
  baselineRef?: string
  /** Write the JSON and SARIF sidecars next to the markdown; defaults to true. */
  sidecars?: boolean
  /** 152-FZ legal attestations JSON (array or `{ "attestations": [...] }`). */
  legalAttestations?: string
  /**
   * Opt-in: run the PM4 profile (static + native gates) and render its section.
   * Defaults to false; the report has no PM4 section and spawns nothing.
   */
  puppetmaster?: boolean
  /** Cancels the write. A cancelled run leaves any previous report untouched. */
  signal?: AbortSignal
  /** Progress lines for the TUI tool part / CLI sink. */
  onProgress?: (line: string) => void
}

export interface FullAuditReportDeps {
  runWorkflow?: (options: { root: string }) => Promise<AuditWorkflowResult>
  gitText?: ReleaseReportDeps["gitText"]
  /** Test/embedding seam for the PM4 profile; gates run only when `runGates` is true. */
  runPuppetMaster?: ReleaseReportDeps["runPuppetMaster"]
  /** Test/embedding seam for the PM4 gate runner inside the default workflow. */
  puppetMasterRunner?: import("./stacks/profiles/puppetmaster-gates").PuppetMasterGateRunner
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
  /** JSON and SARIF sidecars, when they were requested and written. */
  sidecars?: { json: string; sarif: string }
}

export function fullAuditReportPath(root: string, date: string): string {
  return join(root, FULL_AUDIT_DIR, `${date}-audit.md`)
}

/** The version label is explicit, then the manifest, then a deterministic "dev". */
function resolveVersion(root: string, explicit?: string): string {
  const trimmed = explicit?.trim()
  if (trimmed) return trimmed
  try {
    return readReleaseVersion(root)
  } catch {
    return "dev"
  }
}

/**
 * Write the report atomically: the document is rendered to memory first, then
 * written to a sibling temp file and renamed into place. A cancel before the
 * rename removes the temp file and leaves any previous report untouched.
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
  /** Independent verifier attestations for the adversarial section, as JSON text. */
  attestations?: string
  /** Git revision whose baselines are the "before" side of the shrink section. */
  baselineRef?: string
  /** Write the JSON and SARIF sidecars next to the markdown; defaults to true. */
  sidecars?: boolean
  /** Write the artifact; defaults to true. `false` returns the markdown only. */
  write?: boolean
  /** Opt-in PM4 profile and native gate execution; defaults to false. */
  puppetmaster?: boolean
  /** Test/embedding seam for the PM4 profile. */
  runPuppetMaster?: ReleaseReportDeps["runPuppetMaster"]
  signal?: AbortSignal
  onProgress?: (line: string) => void
  gitText?: ReleaseReportDeps["gitText"]
}

/**
 * Render and write `docs/audit/<date>-audit.md` from an already-computed full
 * audit result, using the release-report renderer. `audit full --report` uses
 * this so it does not scan twice, and the TUI/command paths use the same
 * function, so the artifact has one renderer.
 */
export async function writeFullAuditReport(
  options: WriteFullAuditReportOptions,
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
  const cancelled = (): FullAuditReportResult => ({ ...empty, cancelled: true })
  if (options.signal?.aborted) return cancelled()

  const gitText = options.gitText
  let date: string
  try {
    date = resolveReportDate(options.root, options.date, gitText)
  } catch (error) {
    return { ...empty, error: error instanceof Error ? error.message : String(error) }
  }
  const path = options.output ?? fullAuditReportPath(options.root, date)

  let report
  try {
    options.onProgress?.(`▶ render full audit report\n`)
    report = await buildAuditReport(
      {
        root: options.root,
        variant: "full",
        version: resolveVersion(options.root, options.version),
        date,
        output: path,
        // Render only; this module owns the atomic write so a cancel can never
        // leave a half-written artifact.
        write: false,
        command: `nocowboy audit full --report --date ${date}`,
        ...(options.puppetmaster ? { puppetmaster: true } : {}),
        ...(options.attestations ? { attestations: options.attestations } : {}),
        ...(options.baselineRef ? { baselineRef: options.baselineRef } : {}),
      },
      {
        runWorkflow: async () => options.workflow,
        ...(gitText ? { gitText } : {}),
        ...(options.runPuppetMaster ? { runPuppetMaster: options.runPuppetMaster } : {}),
      },
    )
  } catch (error) {
    return { ...empty, date, error: error instanceof Error ? error.message : String(error) }
  }
  if (options.signal?.aborted) return { ...cancelled(), date }

  const counts = {
    exitCode: options.workflow.exitCode,
    findings: report.findings,
    confirmed: report.confirmed.length,
    hypothesis: report.hypothesis.length,
    unchecked: report.unchecked.length,
  }
  if (options.write === false) {
    return { ...empty, ok: true, date, path, markdown: report.markdown, ...counts }
  }

  let sidecars: FullAuditReportResult["sidecars"]
  try {
    options.onProgress?.(`▶ write ${path}\n`)
    if (!writeAtomic(path, report.markdown, options.signal)) return { ...cancelled(), date }
    // Sidecars follow the markdown: a cancelled run never leaves an orphan
    // JSON/SARIF pair for a report that was not written.
    if (options.sidecars !== false) sidecars = writeAuditSidecars(path, report)
  } catch (error) {
    return { ...empty, date, error: error instanceof Error ? error.message : String(error) }
  }
  options.onProgress?.(`report: ${path}\n`)
  return { ok: true, cancelled: false, date, path, markdown: report.markdown, ...counts, ...(sidecars ? { sidecars } : {}) }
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

  const legalAttestations = options.legalAttestations
    ? parseLegalAttestationText(options.legalAttestations)
    : undefined
  const runWorkflow =
    deps.runWorkflow ??
    ((input: { root: string }) =>
      runAuditWorkflow({
        root: input.root,
        mode: "full",
        seenPath: null,
        codeQuality: true,
        security: true,
        legal: true,
        nocowboy: true,
        ...(legalAttestations ? { legalAttestations } : {}),
        ...(options.puppetmaster ? { puppetmaster: true } : {}),
        ...(deps.puppetMasterRunner ? { puppetMasterRunner: deps.puppetMasterRunner } : {}),
      }))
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
    ...(options.attestations ? { attestations: options.attestations } : {}),
    ...(options.baselineRef ? { baselineRef: options.baselineRef } : {}),
    ...(options.sidecars !== undefined ? { sidecars: options.sidecars } : {}),
    ...(options.write !== undefined ? { write: options.write } : {}),
    ...(options.puppetmaster ? { puppetmaster: true } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    ...(deps.gitText ? { gitText: deps.gitText } : {}),
    ...(deps.runPuppetMaster ? { runPuppetMaster: deps.runPuppetMaster } : {}),
  })
}

/** Human-readable one-liner for the CLI/TUI tool part. */
export function formatFullAuditReportResult(result: FullAuditReportResult): string {
  if (result.cancelled) return "Full audit cancelled — no report was written."
  if (result.error) return `Full audit failed: ${result.error}`
  const lines = [
    `Full audit: ${result.exitCode === 0 ? "PASS" : result.exitCode === 2 ? "INCOMPLETE" : "FAIL"} (exit ${result.exitCode})`,
    `report: ${result.path}`,
    `findings: ${result.findings} (confirmed ${result.confirmed}, hypothesis ${result.hypothesis}, unchecked ${result.unchecked})`,
  ]
  if (result.sidecars) lines.push(`sidecars: ${result.sidecars.json}, ${result.sidecars.sarif}`)
  return lines.join("\n")
}
