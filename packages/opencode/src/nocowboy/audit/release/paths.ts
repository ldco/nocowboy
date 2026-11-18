// Artifact paths, sidecars and the reproduce command of an audit report.

import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { toSarif } from "../report"
import type { AuditReportData, AuditReportResult, AuditReportVariant } from "./types/data"
import type { AuditReportSidecars } from "./types/report"
import type { AuditReportOptions } from "./types/options"

const RELEASES_DIR = "docs/releases"
const AUDIT_DIR = "docs/audit"

/** Default artifact path for a release version. */
export function releaseReportPath(root: string, version: string): string {
  return join(root, RELEASES_DIR, `${version}-audit.md`)
}

/**
 * Conventional attestation file for a release: `docs/attestations/<version>/audit-confirmed.json`.
 * The release report picks this up when no `--attestations` file is passed, so
 * one release command fills the adversarial section without a manual flag.
 */
export function releaseAttestationPath(root: string, version: string): string {
  return join(root, "docs", "attestations", version, "audit-confirmed.json")
}

/** Project audit artifact: `docs/audit/<date>-project-audit.md`. */
export function fullReportPath(root: string, date: string): string {
  return join(root, AUDIT_DIR, `${date}-project-audit.md`)
}

/** Completion audit artifact: `docs/audit/<date>-completion-audit.md`. */
export function completionReportPath(root: string, date: string): string {
  return join(root, AUDIT_DIR, `${date}-completion-audit.md`)
}

/** Sidecar paths derived from the markdown artifact path. */
function sidecarPaths(markdownPath: string): AuditReportSidecars {
  const stem = markdownPath.replace(/\.md$/i, "")
  return { json: `${stem}.json`, sarif: `${stem}.sarif.json` }
}

function writeSidecars(data: AuditReportData, markdownPath: string): AuditReportSidecars {
  const paths = sidecarPaths(markdownPath)
  mkdirSync(dirname(paths.json), { recursive: true })
  writeFileSync(paths.json, JSON.stringify(data, null, 2) + "\n", "utf-8")
  const sarif = toSarif(data.confirmed.concat(data.hypothesis), {
    toolVersion: data.version,
  })
  const run = sarif.runs[0]
  if (run) {
    run.properties = {
      audit: {
        variant: data.variant,
        layer: data.layer,
        version: data.version,
        date: data.date,
      },
    }
  }
  writeFileSync(paths.sarif, JSON.stringify(sarif, null, 2) + "\n", "utf-8")
  return paths
}

/**
 * Write the JSON and SARIF sidecars for an already-built report. The caller
 * owns the markdown write (the audit-button path writes it atomically), so the
 * sidecars are emitted only after the markdown is safely in place.
 */
export function writeAuditSidecars(markdownPath: string, report: AuditReportResult): AuditReportSidecars {
  const { path: _path, markdown: _markdown, sidecars: _sidecars, ...data } = report
  return writeSidecars(data, markdownPath)
}

/** The command a reader runs to reproduce this exact artifact. */
export function reproductionCommand(
  variant: AuditReportVariant,
  version: string,
  date: string,
  options: AuditReportOptions,
  attestations: boolean,
): string {
  const parts =
    variant === "release"
      ? ["bun run audit:release-report", `--version ${version}`, `--date ${date}`]
      : variant === "completion"
        ? ["bun run scripts/verify-roadmap.ts --all", "# the completion artifact is written by the roadmap audit"]
        : ["bun run audit:full-report", `--date ${date}`]
  if (options.baselineRef) parts.push(`--baseline-ref ${options.baselineRef}`)
  if (options.puppetmaster) parts.push("--puppetmaster")
  if (attestations) parts.push("--attestations <file>")
  return parts.join(" ")
}

export { writeSidecars }
