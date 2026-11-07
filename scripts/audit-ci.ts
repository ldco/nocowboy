#!/usr/bin/env bun
/**
 * CI entry point for the audit merge gate.
 *
 * Runs the same `runMergeGate` the harness runs inside `worktree finish`, so CI
 * and the merge path cannot drift. Exit codes are the gate contract:
 *
 *   0  clean      — every changed file was examined and nothing new is confirmed
 *   1  findings   — a new confirmed finding; the PR/merge is blocked
 *   2  incomplete — a changed file could not be examined, or the run was partial
 *
 * A gate that cannot execute has verified nothing, so it reports 2, never 0.
 *
 * Usage:
 *   bun scripts/audit-ci.ts                      # working tree vs HEAD
 *   bun scripts/audit-ci.ts --base=origin/main   # a PR: <base>...HEAD
 *   bun scripts/audit-ci.ts --staged             # the index (pre-commit)
 *   bun scripts/audit-ci.ts --changed=a.ts,b.py  # an explicit file list
 *   bun scripts/audit-ci.ts --full               # full audit (release / audit #2)
 *
 * Options:
 *   --root <dir>        tree to audit (default: this repository)
 *   --baseline <file>   baseline to gate against (default: the tree's tracked one)
 *   --language <lang>   limit the run to one language or extension
 *   --json              print the result as JSON (the text report goes to stderr)
 */

import { join } from "node:path"
import {
  MERGE_GATE_EXIT_INCOMPLETE,
  runMergeGate,
  type MergeGateOptions,
  type MergeGateResult,
} from "../packages/opencode/src/nocowboy/audit/merge-gate"

/** `--name value` and `--name=value` are both accepted (CI uses the former). */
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

function report(result: MergeGateResult, json: boolean): number {
  if (json) {
    console.log(JSON.stringify(result, null, 2))
    if (!result.ok) console.error(result.text)
  } else {
    console.log(result.text)
  }
  return result.ok ? 0 : result.exitCode || MERGE_GATE_EXIT_INCOMPLETE
}

/**
 * Run the gate and fail closed: a gate that could not execute has not verified
 * anything, so it reports `2` (incomplete) instead of a clean exit.
 */
async function gate(options: MergeGateOptions, json: boolean): Promise<number> {
  try {
    return report(await runMergeGate(options), json)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`audit merge gate: cannot run (${options.mode ?? "diff"}): ${message}`)
    return MERGE_GATE_EXIT_INCOMPLETE
  }
}

function main(): Promise<number> | number {
  const args = process.argv.slice(2)
  if (args.includes("--help") || args.includes("-h")) {
    console.log(
      [
        "usage: bun scripts/audit-ci.ts [--root <dir>] [--base <ref> | --staged | --changed <list> | --full]",
        "                                [--baseline <file>] [--language <lang>] [--json]",
        "",
        "exit: 0 clean, 1 new confirmed finding, 2 incomplete audit",
      ].join("\n"),
    )
    return 0
  }

  const root = option(args, "root") ?? join(import.meta.dir, "..")
  const full = args.includes("--full")
  const explicit = option(args, "changed")?.split(",").map((value) => value.trim()).filter(Boolean)
  const base = option(args, "base")
  const staged = args.includes("--staged")

  return gate(
    {
      root,
      mode: full ? "full" : "diff",
      ...(full ? {} : explicit ? { changed: explicit } : {}),
      ...(full ? {} : base ? { base } : {}),
      ...(full ? {} : staged ? { staged } : {}),
      ...(option(args, "baseline") ? { baselinePath: option(args, "baseline") } : {}),
      ...(option(args, "language") ? { language: option(args, "language") } : {}),
    },
    args.includes("--json"),
  )
}

process.exitCode = await main()
