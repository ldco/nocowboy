#!/usr/bin/env bun
/**
 * Release report entry point: the audit run on NoCowboy itself.
 *
 * Writes `docs/releases/<version>-audit.md` and nothing else. The release path
 * (`packaging/publish.sh`) calls this command, so the published artifact and a
 * local run cannot drift.
 *
 * Determinism: `--date` (or the last commit date / SOURCE_DATE_EPOCH) fixes the
 * header, and `--baseline-ref` fixes the "before" side of the shrink section.
 * The same version, commit, date and ref produce the same bytes.
 *
 * Usage:
 *   bun run audit:release-report
 *   bun run audit:release-report --version 1.24.0 --date 2026-11-07
 *   bun run audit:release-report --baseline-ref master --attestations verdicts.json
 *   bun run audit:release-report --json            # print the data, write nothing
 *
 * Options:
 *   --root <dir>            tree to audit (default: this repository)
 *   --version <semver>      release version (default: packages/opencode/package.json)
 *   --date <YYYY-MM-DD>     deterministic generation date
 *   --baseline-ref <ref>    git revision for the "before" baselines
 *   --attestations <file>   independent verifier verdicts (adversarial section)
 *   --require-verdicts      fail when a confirmed finding has no recorded verdict
 *   --output <file>         artifact path (default: docs/releases/<version>-audit.md)
 *   --json                  print the report data; do not write the markdown
 */

import { join } from "node:path"
import { readFileSync } from "node:fs"
import { buildReleaseReport } from "../packages/opencode/src/nocowboy/audit/release-report"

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
        "usage: bun run audit:release-report [--root <dir>] [--version <semver>] [--date <YYYY-MM-DD>]",
        "                                     [--baseline-ref <ref>] [--attestations <file>] [--require-verdicts]",
        "                                     [--output <file>] [--json]",
        "",
        "writes docs/releases/<version>-audit.md (deterministic for the same inputs)",
      ].join("\n"),
    )
    return 0
  }

  const root = option(args, "root") ?? join(import.meta.dir, "..")
  const json = args.includes("--json")
  const attestationsPath = option(args, "attestations")
  let attestations: string | undefined
  if (attestationsPath) {
    try {
      attestations = readFileSync(attestationsPath.startsWith("/") ? attestationsPath : join(root, attestationsPath), "utf-8")
    } catch (error) {
      console.error(`audit release-report: cannot read attestations: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
  }

  try {
    const result = await buildReleaseReport({
      root,
      ...(option(args, "version") ? { version: option(args, "version")! } : {}),
      ...(option(args, "date") ? { date: option(args, "date")! } : {}),
      ...(option(args, "baseline-ref") ? { baselineRef: option(args, "baseline-ref")! } : {}),
      ...(attestations ? { attestations } : {}),
      ...(args.includes("--require-verdicts") ? { requireVerdicts: true } : {}),
      ...(option(args, "output") ? { output: option(args, "output")! } : {}),
      write: !json,
    })
    if (json) {
      const { markdown: _markdown, ...data } = result
      console.log(JSON.stringify(data, null, 2))
    } else {
      console.log(
        `audit release-report: wrote ${result.path} (${result.findings} finding(s), ${result.confirmed.length} confirmed)`,
      )
    }
    return 0
  } catch (error) {
    console.error(`audit release-report: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

process.exitCode = await main()
