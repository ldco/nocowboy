/**
 * Project and completion audit report (`docs/audit/<date>-project-audit.md`,
 * `docs/audit/<date>-completion-audit.md`).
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
  completionReportPath,
  type AuditReportReview,
  readReleaseVersion,
  resolveReportDate,
  writeAuditSidecars,
  type ReleaseReportDeps,
} from "./release-report"
import { runAuditWorkflow, type AuditWorkflowResult } from "./workflow"
import { skippedGateRunner } from "./stacks/profiles/nocowboy"
import { parseLegalAttestationText } from "./legal/scanner"
import { parseUiAttestationText } from "./ui/scanner"
import type { SemanticAgent } from "./semantic/runner"
import { createLivePolicyAgent, loadAuditPolicy } from "./policy/live"
import { policyCacheIdentity } from "./policy/models"
import type { AuditPolicy } from "./policy/types"

export const FULL_AUDIT_DIR = join("docs", "audit")

export interface FullAuditReportOptions {
  /** Repository root to audit. */
  root: string
  /**
   * Run the agent audit. Defaults to true: `docs/audit/<date>-project-audit.md`
   * is an audit, so it must contain agent findings. `false` is the scan-only
   * completion artifact and is never called an audit.
   */
  audit?: boolean
  /** Write the completion artifact (`-completion-audit.md`) instead of the project one. */
  completion?: boolean
  /** Recorded reviewer verdicts to aggregate into the completion artifact. */
  review?: AuditReportReview
  /**
   * Deterministic date (`YYYY-MM-DD`). Defaults to the last commit date, then
   * `SOURCE_DATE_EPOCH`; the wall clock is never read.
   */
  date?: string
  /** Label for the audited version; defaults to the tree manifest, then "dev". */
  version?: string
  /** Artifact path; defaults to `docs/audit/<date>-project-audit.md` under the root. */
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
  /** UI/UX manual-control attestations JSON (witness/date/reference per control). */
  uiAttestations?: string
  /**
   * Opt-in: run the PM4 profile (static + native gates) and render its section.
   * Defaults to false; the report has no PM4 section and spawns nothing.
   */
  puppetmaster?: boolean
  /** Cancels the write. A cancelled run leaves any previous report untouched. */
  signal?: AbortSignal
  /** Progress lines for the TUI tool part / CLI sink. */
  nativeGates?: boolean
  command?: string
  onProgress?: (line: string) => void
}

export interface FullAuditReportDeps {
  runWorkflow?: (options: { root: string }) => Promise<AuditWorkflowResult>
  /** Injected semantic agent (tests / embedding); skips the live model setup. */
  semanticAgent?: SemanticAgent
  /** Model identity for the semantic cache; required when `semanticAgent` is injected. */
  semanticModel?: string
  /** Pre-resolved `audit.semantic`; skips the config load. */
  semanticSettings?: import("./semantic/live").SemanticSettings
  /** Pre-resolved audit model policy; skips the config + catalog load. */
  policy?: AuditPolicy
  gitText?: ReleaseReportDeps["gitText"]
  /** Test/embedding seam for the PM4 profile; gates run only when `runGates` is true. */
  runPuppetMaster?: ReleaseReportDeps["runPuppetMaster"]
  /** Test/embedding seam for the PM4 gate runner inside the default workflow. */
  puppetMasterRunner?: import("./stacks/profiles/puppetmaster-gates").PuppetMasterGateRunner
}

export type { AuditReportReview }

export interface FullAuditReportResult {
  ok: boolean
  cancelled: boolean
  error?: string
  path?: string
  markdown?: string
  date?: string
  /** Layer the artifact claims: an audit has agent findings; completion is scan-only. */
  layer: "project-audit" | "completion-audit"
  /** Agent outcome, absent on the completion artifact. */
  agent?: {
    model?: string
    checked: number
    unchecked: number
    findings: number
    costUsd: number
    tokens?: number
    calls?: number
    cacheHits: number
  }
  /** Requirement coverage counts, when the requirements layer ran. */
  requirements?: { total: number; mapped: number; scan: number; unchecked: number }
  /** Audit exit code: 0 clean, 1 new confirmed finding, 2 incomplete. */
  exitCode: number
  findings: number
  confirmed: number
  hypothesis: number
  unchecked: number
  /** JSON and SARIF sidecars, when they were requested and written. */
  sidecars?: { json: string; sarif: string }
}

/** Project audit artifact: `docs/audit/<date>-project-audit.md`. */
export function fullAuditReportPath(root: string, date: string): string {
  return join(root, FULL_AUDIT_DIR, `${date}-project-audit.md`)
}

/** Completion artifact: `docs/audit/<date>-completion-audit.md`. */
export function completionAuditReportPath(root: string, date: string): string {
  return join(root, FULL_AUDIT_DIR, `${date}-completion-audit.md`)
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
 *
 * Exported because the audit orchestrator writes the per-domain artifacts and
 * must give the same cancellation guarantee: one atomic-write implementation,
 * so a cancelled run can never leave a half-written report behind.
 */
export function writeAtomic(path: string, markdown: string, signal?: AbortSignal): boolean {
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

/** Agent and requirement counts a result reports without re-reading the report. */
function auditSummary(workflow: AuditWorkflowResult): Pick<
  FullAuditReportResult,
  "agent" | "requirements"
> {
  const semantic = workflow.semantic
  return {
    ...(semantic
      ? {
          agent: {
            ...(semantic.usage?.model ? { model: semantic.usage.model } : {}),
            checked: semantic.coverage.checked.length,
            unchecked: semantic.coverage.unchecked.length,
            findings: semantic.findings.length,
            costUsd: semantic.costUsd,
            ...(semantic.usage?.tokens !== undefined ? { tokens: semantic.usage.tokens } : {}),
            ...(semantic.usage ? { calls: semantic.usage.calls } : {}),
            cacheHits: semantic.cacheHits,
          },
        }
      : {}),
    ...(workflow.requirements
      ? {
          requirements: {
            total: workflow.requirements.coverage.total,
            mapped: workflow.requirements.coverage.mapped,
            scan: workflow.requirements.coverage.scan,
            unchecked: workflow.requirements.coverage.unchecked,
          },
        }
      : {}),
  }
}

export interface WriteFullAuditReportOptions {
  root: string
  /** Result of the full audit; already computed by the caller. */
  workflow: AuditWorkflowResult
  /** Artifact kind; defaults to the project audit. */
  variant?: "project" | "completion"
  /** Recorded reviewer verdicts to aggregate into a completion artifact. */
  review?: AuditReportReview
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
  nativeGates?: boolean
  command?: string
  onProgress?: (line: string) => void
  gitText?: ReleaseReportDeps["gitText"]
}

/**
 * Render and write `docs/audit/<date>-project-audit.md` from an already-computed
 * audit result, using the release-report renderer. `audit project-audit --report` uses
 * this so it does not scan twice, and the TUI/command paths use the same
 * function, so the artifact has one renderer.
 */
export async function writeFullAuditReport(
  options: WriteFullAuditReportOptions,
): Promise<FullAuditReportResult> {
  const variant = options.variant ?? "project"
  const layer: FullAuditReportResult["layer"] = variant === "completion" ? "completion-audit" : "project-audit"
  const summary = auditSummary(options.workflow)
  const empty: FullAuditReportResult = {
    ok: false,
    cancelled: false,
    exitCode: 0,
    findings: 0,
    confirmed: 0,
    hypothesis: 0,
    unchecked: 0,
    layer,
    ...summary,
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
  const path =
    options.output ??
    (variant === "completion" ? completionAuditReportPath(options.root, date) : fullAuditReportPath(options.root, date))

  let report
  try {
    options.onProgress?.(`▶ render full audit report\n`)
    report = await buildAuditReport(
      {
        root: options.root,
        variant: variant === "completion" ? "completion" : "full",
        version: resolveVersion(options.root, options.version),
        date,
        output: path,
        ...(options.review ? { review: options.review } : {}),
        // Render only; this module owns the atomic write so a cancel can never
        // leave a half-written artifact.
        write: false,
        command:
          options.command ??
          (variant === "completion"
            ? "bun run scripts/verify-roadmap.ts --all"
            : `nocowboy audit project-audit --report --date ${date}`),
        ...(options.puppetmaster ? { puppetmaster: true } : {}),
        ...(options.attestations ? { attestations: options.attestations } : {}),
        ...(options.baselineRef ? { baselineRef: options.baselineRef } : {}),
        ...(options.nativeGates === false ? { nativeGates: false } : {}),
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
    layer,
    ...summary,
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
  return { ...empty, ok: true, cancelled: false, date, path, markdown: report.markdown, ...counts, ...(sidecars ? { sidecars } : {}) }
}

/**
 * Run the project audit and write its artifact.
 *
 * A project audit (`audit: true`, the default) runs the agent pass plus the
 * scan and writes `docs/audit/<date>-project-audit.md`. A completion audit
 * (`completion: true`) is 0 LLM: it runs the scan and writes
 * `docs/audit/<date>-completion-audit.md`, which is explicitly labelled
 * scan-only and never called an audit of the code.
 *
 * Never throws for an expected failure: a missing deterministic date, a
 * workflow error, or a cancelled run is returned as a result so the caller can
 * render it. The previous report is never replaced by a partial one.
 */
export async function runFullAuditReport(
  options: FullAuditReportOptions,
  deps: FullAuditReportDeps = {},
): Promise<FullAuditReportResult> {
  const completion = options.completion === true
  const audit = completion ? false : options.audit !== false
  const empty: FullAuditReportResult = {
    ok: false,
    cancelled: false,
    exitCode: 0,
    findings: 0,
    confirmed: 0,
    hypothesis: 0,
    unchecked: 0,
    layer: completion ? "completion-audit" : "project-audit",
  }
  if (options.signal?.aborted) return { ...empty, cancelled: true }

  const legalAttestations = options.legalAttestations
    ? parseLegalAttestationText(options.legalAttestations)
    : undefined
  const uiAttestations = options.uiAttestations ? parseUiAttestationText(options.uiAttestations) : undefined

  let agent = deps.semanticAgent
  let cacheModel = deps.semanticModel
  if (audit && !agent && !deps.runWorkflow) {
    try {
      const policy = deps.policy ?? (await loadAuditPolicy(options.root))
      if (policy.problems.length > 0) {
        return { ...empty, error: `cannot start the project audit agent: audit model policy is invalid: ${policy.problems.join("; ")}` }
      }
      agent = createLivePolicyAgent({ directory: options.root, policy })
      cacheModel = policyCacheIdentity(policy)
    } catch (error) {
      return { ...empty, error: `cannot start the project audit agent: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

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
        design: true,
        ui: true,
        nocowboy: options.nativeGates === false ? { gateRunner: skippedGateRunner } : true,
        ...(agent
          ? {
              semantic: {
                agent,
                ...(cacheModel ? { cache: { model: cacheModel } } : {}),
              },
            }
          : {}),
        ...(legalAttestations ? { legalAttestations } : {}),
        ...(uiAttestations ? { uiAttestations } : {}),
        ...(options.puppetmaster ? { puppetmaster: true } : {}),
        ...(deps.puppetMasterRunner ? { puppetMasterRunner: deps.puppetMasterRunner } : {}),
      }))
  let workflow: AuditWorkflowResult
  try {
    options.onProgress?.(`▶ ${completion ? "completion" : "project"} audit: scanning ${options.root}\n`)
    workflow = await runWorkflow({ root: options.root })
  } catch (error) {
    return { ...empty, error: error instanceof Error ? error.message : String(error) }
  }
  if (options.signal?.aborted) return { ...empty, cancelled: true }
  options.onProgress?.(
    `${audit ? "audit" : "scan"}: ${workflow.targets.length} file(s), ${workflow.findings.length} finding(s)${
      workflow.semantic ? `, ${workflow.semantic.findings.length} agent finding(s)` : ""
    }\n`,
  )

  return writeFullAuditReport({
    root: options.root,
    workflow,
    variant: completion ? "completion" : "project",
    ...(options.review ? { review: options.review } : {}),
    ...(options.date !== undefined ? { date: options.date } : {}),
    ...(options.version !== undefined ? { version: options.version } : {}),
    ...(options.output !== undefined ? { output: options.output } : {}),
    ...(options.attestations ? { attestations: options.attestations } : {}),
    ...(options.baselineRef ? { baselineRef: options.baselineRef } : {}),
    ...(options.nativeGates === false ? { nativeGates: false } : {}),
    ...(options.command ? { command: options.command } : {}),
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
  if (result.cancelled) return "Audit cancelled — no report was written."
  if (result.error) return `Audit failed: ${result.error}`
  const label = result.layer === "completion-audit" ? "Completion audit" : "Project audit"
  const lines = [
    `${label}: ${result.exitCode === 0 ? "PASS" : result.exitCode === 2 ? "INCOMPLETE" : "FAIL"} (exit ${result.exitCode})`,
    `report: ${result.path}`,
    `findings: ${result.findings} (confirmed ${result.confirmed}, hypothesis ${result.hypothesis}, unchecked ${result.unchecked})`,
  ]
  if (result.layer === "completion-audit") {
    lines.push("layer: scan + aggregated review verdicts (0 LLM) — not a code audit")
  } else if (result.agent) {
    lines.push(
      `agent: ${result.agent.checked} cell(s) checked, ${result.agent.unchecked} unchecked, ${result.agent.findings} finding(s)${result.agent.model ? `, model ${result.agent.model}` : ""}${result.agent.cacheHits > 0 ? `, ${result.agent.cacheHits} cache hit(s)` : ""}`,
    )
  } else {
    lines.push("agent: not run — this artifact contains scan findings only")
  }
  if (result.requirements) {
    lines.push(
      `requirements: ${result.requirements.total} (mapped ${result.requirements.mapped}, scan ${result.requirements.scan}, unchecked ${result.requirements.unchecked})`,
    )
  }
  if (result.sidecars) lines.push(`sidecars: ${result.sidecars.json}, ${result.sidecars.sarif}`)
  return lines.join("\n")
}
