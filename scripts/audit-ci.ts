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
 *   bun scripts/audit-ci.ts --full               # full-sweep lane (release completion-audit)
 *   bun scripts/audit-ci.ts --release-budget --enforce --release-version 1.25.0
 *
 * Options:
 *   --root <dir>        tree to audit (default: this repository)
 *   --baseline <file>   baseline to gate against (default: the tree's tracked one)
 *   --language <lang>   limit the run to one language or extension
 *   --json              print the result as JSON (the text report goes to stderr)
 *   --release-budget    run the annotated release budget instead of the merge gate
 *   --enforce           release-budget only: block an over-target detector at or
 *                       after budget.release; without it the check only informs
 *   --release-version   release version for the budget; defaults to package.json
 */

import { join } from "node:path"
import { runBaselineCommand } from "../packages/opencode/src/nocowboy/audit/baseline-command"
import {
  MERGE_GATE_EXIT_FINDINGS,
  MERGE_GATE_EXIT_INCOMPLETE,
  runMergeGate,
  type MergeGateOptions,
  type MergeGateResult,
} from "../packages/opencode/src/nocowboy/audit/merge-gate"
import { runStructureLane } from "../packages/opencode/src/nocowboy/audit/structure-gate"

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

/**
 * The size gate, scoped like the merge gate: the diff lane reads the changed
 * files, the full lane reads the audit scope. It runs first so a grown file is
 * a size regression instead of being buried in unrelated findings.
 */
async function structure(args: readonly string[], root: string): Promise<number> {
  const explicit = option(args, "changed")?.split(",").map((value) => value.trim()).filter(Boolean)
  try {
    const result = await runStructureLane({
      root,
      ...(args.includes("--full") ? { full: true } : {}),
      ...(explicit ? { explicit } : {}),
      ...(option(args, "base") ? { base: option(args, "base")! } : {}),
      ...(args.includes("--staged") ? { staged: true } : {}),
    })
    console.log(result.text)
    return result.ok ? 0 : MERGE_GATE_EXIT_FINDINGS
  } catch (error) {
    console.error(`structure gate: cannot run: ${error instanceof Error ? error.message : String(error)}`)
    return MERGE_GATE_EXIT_INCOMPLETE
  }
}

/**
 * Release-budget mode: the same annotated check as
 * `nocowboy audit baseline --release-check`. Configuration errors go to stderr
 * and report 2 (incomplete), so an unverifiable budget never reads as a pass.
 * An over-target detector exits 1 only when `--enforce` was passed and the
 * version is at or after budget.release; otherwise the table informs and the
 * run exits 0, which is what a hotfix line needs.
 */
async function releaseBudget(
  root: string,
  enforce: boolean,
  version: string | undefined,
  json: boolean,
): Promise<number> {
  const out: string[] = []
  const err: string[] = []
  try {
    const code = await runBaselineCommand(
      {
        root,
        releaseCheck: true,
        ...(enforce ? { enforce: true } : {}),
        ...(version ? { releaseVersion: version } : {}),
        ...(json ? { json: true } : {}),
      },
      { out: (text) => out.push(text), err: (text) => err.push(text) },
    )
    for (const line of out) console.log(line)
    for (const line of err) console.error(line)
    return err.length > 0 ? MERGE_GATE_EXIT_INCOMPLETE : code
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`audit release budget: cannot run: ${message}`)
    return MERGE_GATE_EXIT_INCOMPLETE
  }
}

const USAGE = [
  "usage: bun scripts/audit-ci.ts [--root <dir>] [--base <ref> | --staged | --changed <list> | --full]",
  "                                [--baseline <file>] [--language <lang>] [--json]",
  "       bun scripts/audit-ci.ts --release-budget [--enforce] [--release-version <v>] [--root <dir>] [--json]",
  "",
  "release budget: without --enforce it only informs (hotfix lines stay informational)",
  "exit: 0 clean/within budget, 1 new finding/over target (enforced), 2 incomplete/configuration error",
].join("\n")

function isMergeGateMode(args: readonly string[]): boolean {
  return args.includes("--full") || args.includes("--staged") || Boolean(option(args, "base")) || Boolean(option(args, "changed"))
}

function releaseBudgetMode(args: readonly string[], root: string): number | Promise<number> {
  if (isMergeGateMode(args)) {
    console.error("audit-ci: --release-budget cannot be combined with a merge-gate mode")
    return MERGE_GATE_EXIT_INCOMPLETE
  }
  return releaseBudget(root, args.includes("--enforce"), option(args, "release-version"), args.includes("--json"))
}

async function gateMode(args: readonly string[], root: string): Promise<number> {
  const structureCode = await structure(args, root)
  if (structureCode !== 0) return structureCode
  const full = args.includes("--full")
  const explicit = option(args, "changed")?.split(",").map((value) => value.trim()).filter(Boolean)
  const base = option(args, "base")
  const staged = args.includes("--staged")
  const baseline = option(args, "baseline")
  const language = option(args, "language")
  return gate(
    {
      root,
      mode: full ? "full" : "diff",
      ...(full ? {} : explicit ? { changed: explicit } : {}),
      ...(full ? {} : base ? { base } : {}),
      ...(full ? {} : staged ? { staged } : {}),
      ...(baseline ? { baselinePath: baseline } : {}),
      ...(language ? { language } : {}),
    },
    args.includes("--json"),
  )
}

function main(): Promise<number> | number {
  const args = process.argv.slice(2)
  if (args.includes("--help") || args.includes("-h")) {
    console.log(USAGE)
    return 0
  }
  const root = option(args, "root") ?? join(import.meta.dir, "..")
  if (args.includes("--release-budget")) return releaseBudgetMode(args, root)
  if (args.includes("--enforce")) {
    console.error("audit-ci: --enforce requires --release-budget")
    return MERGE_GATE_EXIT_INCOMPLETE
  }
  return gateMode(args, root)
}

process.exitCode = await main()
