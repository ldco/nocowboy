import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { AuditIO, ProjectReportArgs, ReleaseReportArgs } from "./audit-types"
import { errorText, resolvePath } from "./audit-cli-support"
import { buildReleaseReport, readReleaseVersion } from "@/nocowboy/audit/release-report"

type AttestationFile = { text?: string; code?: number }
type ProjectReportFiles = { attestations?: string; legalAttestations?: string; uiAttestations?: string }

function readAttestationFile(
  root: string,
  label: string,
  value: string | undefined,
  io: AuditIO,
  prefix: string,
): AttestationFile {
  if (!value) return {}
  const path = value.startsWith("/") ? value : join(root, value)
  try {
    return { text: readFileSync(path, "utf-8") }
  } catch (error) {
    io.err(`${prefix}: cannot read ${label}: ${errorText(error)}`)
    return { code: 1 }
  }
}

export function readReleaseAttestations(root: string, args: ReleaseReportArgs, io: AuditIO) {
  const attestations = readAttestationFile(root, "attestations", args.attestations, io, "audit release-report")
  if (attestations.code !== undefined) return { ok: false as const, code: attestations.code }
  const legal = readAttestationFile(root, "legal attestations", args.legalAttestations, io, "audit release-report")
  if (legal.code !== undefined) return { ok: false as const, code: legal.code }
  const ui = readAttestationFile(root, "UI attestations", args.uiAttestations, io, "audit release-report")
  if (ui.code !== undefined) return { ok: false as const, code: ui.code }
  return {
    ok: true as const,
    ...(attestations.text ? { attestations: attestations.text } : {}),
    ...(legal.text ? { legalAttestations: legal.text } : {}),
    ...(ui.text ? { uiAttestations: ui.text } : {}),
  }
}

export function releaseReportOptions(root: string, args: ReleaseReportArgs, files: ProjectReportFiles) {
  return {
    root,
    version: args.version ?? readReleaseVersion(root),
    ...(args.date ? { date: args.date } : {}),
    ...(args.baselineRef ? { baselineRef: args.baselineRef } : {}),
    ...(files.attestations ? { attestations: files.attestations } : {}),
    ...(files.legalAttestations ? { legalAttestations: files.legalAttestations } : {}),
    ...(files.uiAttestations ? { uiAttestations: files.uiAttestations } : {}),
    ...(args.requireVerdicts ? { requireVerdicts: true } : {}),
    ...(args.output ? { output: args.output.startsWith("/") ? args.output : join(root, args.output) } : {}),
    write: args.json !== true,
  }
}

export function outputReleaseReport(
  result: Awaited<ReturnType<typeof buildReleaseReport>>,
  json: boolean,
  io: AuditIO,
) {
  if (json) {
    const { markdown: _markdown, ...data } = result
    io.out(JSON.stringify(data, null, 2))
  } else {
    io.out(`audit release-report: wrote ${result.path} (${result.findings} finding(s), ${result.confirmed.length} confirmed)`)
  }
}

export function readProjectReportAttestations(root: string, args: ProjectReportArgs, io: AuditIO) {
  const attestations = readAttestationFile(root, "attestations", args.attestations, io, "audit project-report")
  if (attestations.code !== undefined) return { ok: false as const, code: attestations.code }
  const legal = readAttestationFile(root, "legal attestations", args.legalAttestations, io, "audit project-report")
  if (legal.code !== undefined) return { ok: false as const, code: legal.code }
  const ui = readAttestationFile(root, "UI attestations", args.uiAttestations, io, "audit project-report")
  if (ui.code !== undefined) return { ok: false as const, code: ui.code }
  return {
    ok: true as const,
    ...(attestations.text ? { attestations: attestations.text } : {}),
    ...(legal.text ? { legalAttestations: legal.text } : {}),
    ...(ui.text ? { uiAttestations: ui.text } : {}),
  }
}

function projectReportCommand(args: ProjectReportArgs, date: string): string {
  return [
    "nocowboy audit project-report",
    `--date ${date}`,
    ...(args.audit === true ? ["--audit"] : []),
    ...(args.nativeGates === false ? ["--no-native-gates"] : []),
    ...(args.output ? [`--output ${args.output}`] : []),
  ].join(" ")
}

export function projectReportOptions(
  root: string,
  args: ProjectReportArgs,
  date: string,
  files: ProjectReportFiles,
) {
  return {
    root,
    audit: args.audit === true,
    date,
    command: projectReportCommand(args, date),
    ...(args.output ? { output: resolvePath(root, args.output) } : {}),
    ...(args.baselineRef ? { baselineRef: args.baselineRef } : {}),
    ...(files.attestations ? { attestations: files.attestations } : {}),
    ...(files.legalAttestations ? { legalAttestations: files.legalAttestations } : {}),
    ...(files.uiAttestations ? { uiAttestations: files.uiAttestations } : {}),
    ...(args.puppetmaster ? { puppetmaster: true } : {}),
    ...(args.nativeGates === false ? { nativeGates: false } : {}),
  }
}
