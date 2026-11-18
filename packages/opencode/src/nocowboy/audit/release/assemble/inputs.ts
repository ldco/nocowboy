// Resolve the run inputs: version, date, attestations, the audit run itself.

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { AUDIT_BASELINE_NOTES_PATH, loadBaselineNotes } from "../../baseline-notes"
import { buildPrecisionReport, scanCleanCorpus, type PrecisionReport } from "../../precision"
import { BOUNDARY_ALLOWLIST_PATH, loadBoundaryAllowlist, scanBoundaryProject } from "../../rules/boundary"
import { runAuditWorkflow, type AuditWorkflowResult } from "../../workflow"
import { resolveReportDate } from "../../markdown"
import { skippedGateRunner } from "../../stacks/profiles/nocowboy"
import { parseLegalAttestationText } from "../../legal/scanner"
import { parseUiAttestationText } from "../../ui/scanner"
import { readReleaseVersion, summarizeDetectors } from "../collect/baseline"
import { releaseAttestationPath } from "../paths"
import type { AuditReportVariant } from "../types/data"
import type { AuditReportOptions, ReleaseReportDeps } from "../types/options"
import type { DetectorSummary } from "../types/report"

/** Everything the run produces outside the option record. */
export type Inputs = {
  root: string
  variant: AuditReportVariant
  version: string
  date: string
  attestations: string | undefined
  defaultAttestationPath: string | undefined
  workflow: AuditWorkflowResult
  precision: PrecisionReport
  detectors: DetectorSummary[]
}

/** The release path supplies the version-keyed attestation file automatically. */
function resolveAttestations(options: AuditReportOptions, variant: AuditReportVariant, root: string, version: string) {
  const defaultAttestationPath = variant === "release" ? releaseAttestationPath(root, version) : undefined
  // An explicit `attestations` text still wins (tests, embedding, a non-default file).
  const attestations =
    options.attestations ??
    (defaultAttestationPath && existsSync(defaultAttestationPath) ? readFileSync(defaultAttestationPath, "utf-8") : undefined)
  return { attestations, defaultAttestationPath }
}

/** The audit run itself, with the attestations the caller supplied. */
async function resolveWorkflow(options: AuditReportOptions, deps: ReleaseReportDeps, root: string) {
  const legalAttestations = options.legalAttestations ? parseLegalAttestationText(options.legalAttestations) : undefined
  const uiAttestations = options.uiAttestations ? parseUiAttestationText(options.uiAttestations) : undefined
  const run =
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
        ...(legalAttestations ? { legalAttestations } : {}),
        ...(uiAttestations ? { uiAttestations } : {}),
        ...(options.puppetmaster ? { puppetmaster: true } : {}),
      }))
  return run({ root })
}

/** Detector coverage: what each family reports now against its baseline. */
function summarize(
  options: AuditReportOptions,
  deps: ReleaseReportDeps,
  root: string,
  workflow: AuditWorkflowResult,
  date: string,
): DetectorSummary[] {
  const notesPath = join(root, AUDIT_BASELINE_NOTES_PATH)
  const notes = existsSync(notesPath) ? loadBaselineNotes(notesPath) : undefined
  const now = deps.now ?? new Date(`${date}T00:00:00Z`)
  const boundary = scanBoundaryProject(root, {
    allowlist: loadBoundaryAllowlist(join(root, BOUNDARY_ALLOWLIST_PATH)),
  }).findings
  return summarizeDetectors({
    root,
    current: {
      graph: workflow.findings.filter((finding) => finding.ruleId.startsWith("graph/")),
      workflow: workflow.findings,
      boundary,
    },
    ...(options.baselineRef ? { baselineRef: options.baselineRef } : {}),
    ...(notes ? { notes } : {}),
    now,
    ...(deps.gitText ? { git: deps.gitText } : {}),
  })
}

/** Version, date, attestations and the audit run itself. */
export async function resolveInputs(
  options: AuditReportOptions,
  deps: ReleaseReportDeps,
  variant: AuditReportVariant,
): Promise<Inputs> {
  const root = options.root
  const version = (options.version ?? readReleaseVersion(root)).trim()
  if (version === "") throw new Error("audit report version must not be empty")
  const { attestations, defaultAttestationPath } = resolveAttestations(options, variant, root, version)
  const date = resolveReportDate(root, options.date, deps.gitText)
  const workflow = await resolveWorkflow(options, deps, root)
  const precision = await (deps.precision ?? (async () => buildPrecisionReport(await scanCleanCorpus())))()
  const detectors = summarize(options, deps, root, workflow, date)
  return {
    root,
    variant,
    version,
    date,
    attestations,
    defaultAttestationPath,
    workflow,
    precision,
    detectors,
  }
}
