#!/usr/bin/env bun
/**
 * Project audit report entry point: the audit run on NoCowboy at any moment.
 *
 * Writes `docs/audit/<date>-project-audit.md` plus the JSON and SARIF sidecars. This is
 * the script form of `nocowboy audit project-audit --report`; both funnel into the same
 * builder and renderer as the release report, so the artifacts cannot drift.
 *
 * Determinism: `--date` (or the last commit date / SOURCE_DATE_EPOCH) fixes the
 * header, and `--baseline-ref` fixes the "before" side of the shrink section.
 * The same commit, date and ref produce the same bytes.
 *
 * Usage:
 *   bun run audit:full-report
 *   bun run audit:full-report --date 2026-11-07
 *   bun run audit:full-report --baseline-ref master --attestations verdicts.json
 *   bun run audit:full-report --out docs/audit/manual.md
 *   bun run audit:full-report --puppetmaster
 *
 * Options:
 *   --root <dir>            tree to audit (default: this repository)
 *   --date <YYYY-MM-DD>     deterministic generation date
 *   --baseline-ref <ref>    git revision for the "before" baselines
 *   --attestations <file>   independent verifier verdicts (adversarial section)
 *   --output <file>         artifact path (default: docs/audit/<date>-project-audit.md)
 *   --puppetmaster          opt-in: run the PuppetMaster 4 profile + native gates
 *   --no-audit              scan-only debug run; the artifact says so
 */

import { join } from "node:path"
import { readFileSync } from "node:fs"
import { runFullAuditReport } from "../packages/opencode/src/nocowboy/audit/full-report"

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

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  if (args.includes("--help") || args.includes("-h")) {
    console.log(
      [
        "usage: bun run audit:full-report [--root <dir>] [--date <YYYY-MM-DD>] [--baseline-ref <ref>]",
        "                                      [--attestations <file>] [--output <file>] [--puppetmaster]",
        "                                      [--no-audit]",
        "",
        "writes docs/audit/<date>-project-audit.md plus .json and .sarif.json sidecars",
        "(deterministic for the same inputs)",
      ].join("\n"),
    )
    return 0
  }

  const root = option(args, "root") ?? join(import.meta.dir, "..")
  const attestationsPath = option(args, "attestations")
  let attestations: string | undefined
  if (attestationsPath) {
    try {
      attestations = readFileSync(attestationsPath.startsWith("/") ? attestationsPath : join(root, attestationsPath), "utf-8")
    } catch (error) {
      console.error(`project audit report: cannot read attestations: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
  }

  const result = await runFullAuditReport({
    root,
    ...(option(args, "date") ? { date: option(args, "date")! } : {}),
    ...(option(args, "baseline-ref") ? { baselineRef: option(args, "baseline-ref")! } : {}),
    ...(attestations ? { attestations } : {}),
    ...(option(args, "output") ? { output: option(args, "output")! } : {}),
    ...(args.includes("--puppetmaster") ? { puppetmaster: true } : {}),
    ...(args.includes("--no-audit") ? { audit: false } : {}),
  })
  if (!result.ok) {
    console.error(`project audit report: ${result.cancelled ? "cancelled" : (result.error ?? "unknown error")}`)
    return 1
  }
  const sidecars = result.sidecars ? `; sidecars ${result.sidecars.json}, ${result.sidecars.sarif}` : ""
  console.log(
    `project audit report: wrote ${result.path} (${result.findings} finding(s), ${result.confirmed} confirmed${sidecars})`,
  )
  return 0
}

process.exitCode = await main()
