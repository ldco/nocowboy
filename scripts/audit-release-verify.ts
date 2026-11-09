#!/usr/bin/env bun
/**
 * Release preflight: run `audit verify` on the current tree before the release
 * report is generated.
 *
 * The release path (`packaging/publish.sh`) calls this command between the
 * enforced budget and `audit release-report`. It reuses the `audit verify`
 * engine (`runVerify` from `cli/cmd/audit.ts`): the same attestation parser, the
 * same independence/read-only configuration and the same verdict merging. No
 * second verification format exists.
 *
 * The verdict set is the audit's *confirmed* findings. For every confirmed
 * finding that has no recorded verdict the command names it in the release log.
 * `--require-verdicts` turns that gap into a non-zero exit, so a release policy
 * can refuse to publish unverified confirmed findings; the report itself always
 * marks the gap explicitly.
 *
 * Attestation file: `docs/attestations/<version>/audit-confirmed.json`
 * (override with `--attestations`). The format is documented in
 * `docs/features/audit-release-verifier-wiring.md`. `--print-template` emits a
 * valid skeleton and the confirmed finding ids that need a verdict, so the file
 * is reproducible with one command.
 *
 * Usage:
 *   bun run audit:release-verify --version 1.25.0
 *   bun run audit:release-verify --version 1.25.0 --attestations verdicts.json
 *   bun run audit:release-verify --version 1.25.0 --require-verdicts
 *   bun run audit:release-verify --version 1.25.0 --check
 *   bun run audit:release-verify --version 1.25.0 --print-template > verdicts.json
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runQualityGate, runVerify } from "../packages/opencode/src/cli/cmd/audit"
import type { AuditFinding } from "../packages/opencode/src/nocowboy/audit/finding"
import { readReleaseVersion, releaseAttestationPath } from "../packages/opencode/src/nocowboy/audit/release-report"
import { parseAttestationFile } from "../packages/opencode/src/nocowboy/audit/verify/verifier"
import { runAuditWorkflow, type AuditWorkflowResult } from "../packages/opencode/src/nocowboy/audit/workflow"

function option(args: string[], name: string): string | undefined {
  const prefix = `--${name}=`
  for (const arg of args) {
    if (arg.startsWith(prefix)) return arg.slice(prefix.length)
  }
  const at = args.indexOf(`--${name}`)
  if (at === -1) return undefined
  const value = args[at + 1]
  return value !== undefined && !value.startsWith("--") ? value : undefined
}

/** The subset of `audit verify --json` this command consumes. */
export interface VerifyPayload {
  totals: { findings: number; confirmed: number; rejected: number; unverified: number }
  precision: number | null
  unverified: Array<{ finding: AuditFinding; reason: string }>
}

export interface ReleaseVerifyOptions {
  root: string
  version: string
  /** Absolute attestation file; defaults to the version-keyed conventional path. */
  attestationsPath?: string
  /** Non-zero exit when a confirmed finding has no recorded verdict. */
  requireVerdicts?: boolean
  /** Structure/wiring only: the file must exist, parse and name current findings. */
  check?: boolean
  /** Valid skeleton for the attestation file, plus the ids that need a verdict. */
  printTemplate?: boolean
  detector?: { agent: string; model: string }
}

export interface ReleaseVerifyFinding {
  id: string
  path: string
  line: number
  ruleId: string
}

export interface ReleaseVerifyReport {
  version: string
  attestationsPath: string
  supplied: boolean
  /** Confirmed findings in this tree. */
  confirmed: number
  totals: VerifyPayload["totals"]
  precision: number | null
  /** Confirmed findings with no recorded verdict. */
  missing: ReleaseVerifyFinding[]
  /** Attested ids that are no longer findings in this tree (a stale file). */
  stale: string[]
}

export interface ReleaseVerifyDeps {
  runWorkflow?: (root: string) => Promise<AuditWorkflowResult>
  /** Defaults to the `audit verify` engine (`runVerify`). */
  verify?: (input: { findings: readonly AuditFinding[]; attestations: string; root: string }) => Promise<VerifyPayload>
}

const DEFAULT_DETECTOR = { agent: "worker", model: "deepseek/deepseek-v4-flash" }

/** Drive the real `audit verify` CLI handler and capture its JSON payload. */
async function auditVerify(
  input: { findings: readonly AuditFinding[]; attestations: string; root: string },
): Promise<VerifyPayload> {
  const dir = mkdtempSync(join(tmpdir(), "nocowboy-release-verify-"))
  const findingsPath = join(dir, "confirmed-findings.json")
  try {
    writeFileSync(findingsPath, JSON.stringify({ findings: input.findings }), "utf-8")
    const out: string[] = []
    const err: string[] = []
    const code = await runVerify(
      { input: findingsPath, attestations: input.attestations, repro: false, json: true },
      { out: (text) => out.push(text), err: (text) => err.push(text) },
      { cwd: input.root, settings: {} },
    )
    if (code !== 0) throw new Error(err.join("") || "audit verify failed")
    return JSON.parse(out.join("")) as VerifyPayload
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function missingFrom(payload: VerifyPayload): ReleaseVerifyFinding[] {
  return payload.unverified.map((entry) => ({
    id: entry.finding.id,
    path: entry.finding.path,
    line: entry.finding.line,
    ruleId: entry.finding.ruleId,
  }))
}

/**
 * Run the release verification preflight. Returns the report and the exit code:
 * `1` when the attestation file is missing under `--check`, names a stale id, or
 * a confirmed finding has no verdict under `--require-verdicts`.
 */
export async function releaseVerify(
  options: ReleaseVerifyOptions,
  deps: ReleaseVerifyDeps = {},
): Promise<{ code: number; report: ReleaseVerifyReport; text: string }> {
  const attestationsPath = options.attestationsPath ?? releaseAttestationPath(options.root, options.version)
  const supplied = existsSync(attestationsPath)
  const runWorkflow = deps.runWorkflow ?? ((root: string) => runAuditWorkflow({ root, mode: "full", seenPath: null }))
  const workflow = await runWorkflow(options.root)
  const confirmed = workflow.sections.confirmed
  const allIds = new Set(workflow.findings.map((finding) => finding.id))

  if (options.printTemplate) {
    const file = {
      verifier: { agent: "reviewer", model: "moonshotai/kimi-k3" },
      detector: options.detector ?? DEFAULT_DETECTOR,
      attestations: [],
    }
    const text = JSON.stringify(file, null, 2) + "\n"
    return {
      code: 0,
      report: {
        version: options.version,
        attestationsPath,
        supplied,
        confirmed: confirmed.length,
        totals: { findings: 0, confirmed: 0, rejected: 0, unverified: 0 },
        precision: null,
        missing: confirmed.map((finding) => ({
          id: finding.id,
          path: finding.path,
          line: finding.line,
          ruleId: finding.ruleId,
        })),
        stale: [],
      },
      text,
    }
  }

  if (!supplied) {
    const report: ReleaseVerifyReport = {
      version: options.version,
      attestationsPath,
      supplied: false,
      confirmed: confirmed.length,
      totals: { findings: 0, confirmed: 0, rejected: 0, unverified: confirmed.length },
      precision: null,
      missing: confirmed.map((finding) => ({
        id: finding.id,
        path: finding.path,
        line: finding.line,
        ruleId: finding.ruleId,
      })),
      stale: [],
    }
    const because = `no attestation file at ${attestationsPath}`
    const text =
      `audit release-verify: ${because}; ${confirmed.length} confirmed finding(s) have no independent verdict\n` +
      "pass --attestations <file> or --require-verdicts to make this fatal"
    // Nothing to verify means no file is required: the gate is about confirmed
    // findings that ship without an independent verdict.
    const fatal = confirmed.length > 0 && (options.requireVerdicts === true || options.check === true)
    const code = fatal ? 1 : 0
    return { code, report, text }
  }

  // Parse once here to validate the trust boundary and to report stale ids. The
  // `audit verify` engine parses and validates it again on its own path.
  const text = readFileSync(attestationsPath, "utf-8")
  const file = parseAttestationFile(text)
  if (!file.detector) {
    const report: ReleaseVerifyReport = {
      version: options.version,
      attestationsPath,
      supplied: true,
      confirmed: confirmed.length,
      totals: { findings: 0, confirmed: 0, rejected: 0, unverified: confirmed.length },
      precision: null,
      missing: [],
      stale: [],
    }
    return {
      code: 1,
      report,
      text: "audit release-verify: the attestation file must declare the detector identity",
    }
  }
  const stale = file.attestations.map((attestation) => attestation.findingId).filter((id) => !allIds.has(id))
  const verify = deps.verify ?? auditVerify
  const payload = await verify({ findings: confirmed, attestations: attestationsPath, root: options.root })
  const missing = missingFrom(payload)
  const report: ReleaseVerifyReport = {
    version: options.version,
    attestationsPath,
    supplied: true,
    confirmed: confirmed.length,
    totals: payload.totals,
    precision: payload.precision,
    missing,
    stale,
  }
  if (options.check && stale.length > 0) {
    return {
      code: 1,
      report,
      text: `audit release-verify: ${stale.length} attestation(s) name a finding that is not in this tree: ${stale.join(", ")}`,
    }
  }
  if (options.requireVerdicts && missing.length > 0) {
    return {
      code: 1,
      report,
      text: `audit release-verify: ${missing.length} confirmed finding(s) have no recorded verdict (${attestationsPath})\n${renderMissing(missing)}`,
    }
  }
  return {
    code: 0,
    report,
    text: renderReport(report),
  }
}

function renderMissing(missing: readonly ReleaseVerifyFinding[]): string {
  return missing
    .slice(0, 60)
    .map((entry) => `  ${entry.path}:${entry.line}  ${entry.ruleId}  ${entry.id}`)
    .join("\n")
}

function renderReport(report: ReleaseVerifyReport): string {
  const lines = [
    `audit release-verify: ${report.confirmed} confirmed finding(s), ${report.totals.confirmed} confirmed by the verifier, ${report.totals.rejected} rejected, ${report.missing.length} without a verdict`,
    `attestations: ${report.attestationsPath}`,
  ]
  if (report.precision !== null) lines.push(`precision: ${report.precision.toFixed(2)}`)
  if (report.stale.length > 0) {
    lines.push(`stale attestations (not in this tree): ${report.stale.length}`)
  }
  if (report.missing.length > 0) {
    lines.push(`confirmed findings without a verdict: ${report.missing.length}`)
    lines.push(renderMissing(report.missing))
  }
  return lines.join("\n")
}

function detectorOption(args: string[]): { agent: string; model: string } | undefined {
  const agent = option(args, "detector-agent")
  const model = option(args, "detector-model")
  if (!agent && !model) return undefined
  return { agent: agent ?? DEFAULT_DETECTOR.agent, model: model ?? DEFAULT_DETECTOR.model }
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      [
        "usage: bun run audit:release-verify [--version <semver>] [--root <dir>] [--attestations <file>]",
        "                                      [--require-verdicts] [--check] [--print-template] [--json]",
        "                                      [--no-quality-gate]",
        "",
        "runs the release quality gate, then `audit verify` over the audit's confirmed findings",
        `attestation file: docs/attestations/<version>/audit-confirmed.json`,
      ].join("\n"),
    )
    return 0
  }
  const root = option(argv, "root") ?? join(import.meta.dir, "..")
  // The quality gate blocks a release whose audit detectors are below target.
  // `--check` is a structure/wiring probe and `--print-template` writes an
  // attestation skeleton; neither is a release decision, so neither pays the
  // corpus run.
  if (!argv.includes("--check") && !argv.includes("--print-template") && !argv.includes("--no-quality-gate")) {
    const gate = await runQualityGate({ root }, { out: console.log, err: console.error })
    if (gate !== 0) {
      process.stderr.write("audit release-verify: the audit quality gate blocked the release\n")
      return gate
    }
  }
  const attestationsPath = option(argv, "attestations")
  const detector = detectorOption(argv)
  let result: Awaited<ReturnType<typeof releaseVerify>>
  try {
    const version = option(argv, "version") ?? readReleaseVersion(root)
    result = await releaseVerify({
      root,
      version,
      ...(attestationsPath
        ? { attestationsPath: attestationsPath.startsWith("/") ? attestationsPath : join(root, attestationsPath) }
        : {}),
      ...(detector ? { detector } : {}),
      requireVerdicts: argv.includes("--require-verdicts"),
      check: argv.includes("--check"),
      printTemplate: argv.includes("--print-template"),
    })
  } catch (error) {
    process.stderr.write(
      `audit release-verify: ${error instanceof Error ? error.message : String(error)}\n`,
    )
    return 1
  }
  const { code, report, text } = result
  if (argv.includes("--print-template")) {
    process.stdout.write(text)
  } else if (argv.includes("--json")) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(text)
  }
  if (argv.includes("--print-template") && report.missing.length > 0) {
    process.stderr.write(
      `audit release-verify: ${report.missing.length} confirmed finding(s) need a verdict:\n${renderMissing(report.missing)}\n`,
    )
  }
  return code
}

if (import.meta.main) process.exitCode = await main()
