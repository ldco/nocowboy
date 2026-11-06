#!/usr/bin/env bun
/**
 * Quality ratchet.
 *
 * Ten metrics that the audit flagged, guarded so they can only go down:
 *
 *  1. `empty-catch-uncommented` — an empty `catch {}` hides a failure. It is
 *     allowed only when the block carries a comment explaining why swallowing is
 *     correct (or a trailing comment on the same line). This count must be 0.
 *  2. `as-any` — a type escape hatch. The count is compared against a baseline
 *     and may not grow.
 *  3–10. Eight AST rules in `src/nocowboy/audit/rules/unsafe.ts`: non-null
 *     assertions, floating promises, unawaited async calls, `process.exit`
 *     outside an entrypoint, raw `child_process`, `spawn` without cleanup,
 *     listeners without removal and timers without clearing. Each has its own
 *     baseline entry and may not grow.
 *
 * Every metric is a reviewed baseline: `--update` records the current tree, a
 * later change that adds a finding fails the hook until it is removed or the
 * baseline is deliberately raised (a reviewed diff).
 *
 * Usage:
 *   bun scripts/quality-ratchet.ts            # verify (exit 1 on regression)
 *   bun scripts/quality-ratchet.ts --update   # accept the current numbers
 */

import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs"
import { join, relative } from "node:path"
import { countByRule, scanUnsafeSource, UNSAFE_RULES } from "../packages/opencode/src/nocowboy/audit/rules/unsafe"
import type { AuditFinding } from "../packages/opencode/src/nocowboy/audit/finding"

const DEFAULT_ROOT = join(import.meta.dir, "..")
const DEFAULT_SCAN_DIRS = ["packages/opencode/src", "packages/core/src", "packages/llm/src"]
const EXTENSIONS = [".ts", ".tsx"]

export interface RatchetOptions {
  /** Repository root; defaults to the checkout that contains this script. */
  root?: string
  /** Baseline file; defaults to `<root>/scripts/quality-baseline.json`. */
  baselinePath?: string
  /** Accept the current numbers instead of verifying. */
  update?: boolean
  /** Directories (relative to root) to scan. */
  scanDirs?: readonly string[]
}

export interface RatchetResult {
  ok: boolean
  updated: boolean
  current: Record<string, number>
  baseline: Record<string, number>
  problems: string[]
  findings: AuditFinding[]
  output: string[]
}

interface Baseline {
  "empty-catch-uncommented": number
  "as-any": number
  [rule: string]: number
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry.startsWith(".")) continue
    const full = join(dir, entry)
    // Broken symlinks (e.g. vendored AGENTS.md) make stat throw; skip them.
    let stat
    try {
      stat = statSync(full)
    } catch {
      continue
    }
    if (stat.isDirectory()) out.push(...walk(full))
    else if (EXTENSIONS.some((ext) => entry.endsWith(ext))) out.push(full)
  }
  return out
}

/** Find empty catch blocks and report the ones with no explanation. */
function scanEmptyCatches(files: string[], root: string): { total: number; uncommented: { file: string; line: number }[] } {
  const uncommented: { file: string; line: number }[] = []
  let total = 0
  for (const file of files) {
    const lines = readFileSync(file, "utf-8").split("\n")
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? ""
      const match = line.match(/catch\s*(\([^)]*\))?\s*\{/)
      if (!match) continue
      // How much of the block is on this line after `{`, and is it closed here?
      const afterBrace = line.slice((match.index ?? 0) + match[0].length)
      const closesHere = afterBrace.includes("}")
      const inlineBody = closesHere ? afterBrace.slice(0, afterBrace.indexOf("}")) : afterBrace
      const blockLines = [line]
      if (!closesHere) {
        for (let j = i + 1; j < lines.length; j++) {
          blockLines.push(lines[j] ?? "")
          if ((lines[j] ?? "").includes("}")) break
        }
      }
      const body = closesHere ? inlineBody : blockLines.slice(1).join("\n").replace(/\}\s*$/, "")
      const isEmpty = body.trim().length === 0
      if (!isEmpty) continue
      total++
      const hasComment = /\/\/|\/\*/.test(line) || /\/\/|\/\*/.test(blockLines.join("\n"))
      if (!hasComment) uncommented.push({ file: relative(root, file), line: i + 1 })
    }
  }
  return { total, uncommented }
}

function countAsAny(files: string[], root: string): { file: string; line: number }[] {
  const hits: { file: string; line: number }[] = []
  for (const file of files) {
    const lines = readFileSync(file, "utf-8").split("\n")
    lines.forEach((line, index) => {
      if (/\bas\s+any\b/.test(line)) hits.push({ file: relative(root, file), line: index + 1 })
    })
  }
  return hits
}

function scanUnsafe(files: string[], root: string): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    const path = relative(root, file).replace(/\\/g, "/")
    findings.push(...scanUnsafeSource(path, readFileSync(file, "utf-8")))
  }
  return findings
}

function readBaseline(path: string): Baseline {
  if (!existsSync(path)) {
    const empty: Baseline = { "empty-catch-uncommented": 0, "as-any": 0 }
    for (const rule of UNSAFE_RULES) empty[rule.id] = 0
    return empty
  }
  const parsed = JSON.parse(readFileSync(path, "utf-8")) as Partial<Baseline>
  const baseline: Baseline = { "empty-catch-uncommented": 0, "as-any": 0 }
  for (const rule of UNSAFE_RULES) baseline[rule.id] = parsed[rule.id] ?? 0
  baseline["empty-catch-uncommented"] = parsed["empty-catch-uncommented"] ?? 0
  baseline["as-any"] = parsed["as-any"] ?? 0
  return baseline
}

/**
 * Run the ratchet. Pure with respect to the repository until `update` is set:
 * verification only reads, `update` rewrites the baseline file.
 */
export function runRatchet(options: RatchetOptions = {}): RatchetResult {
  const root = options.root ?? process.env.QUALITY_RATCHET_ROOT ?? DEFAULT_ROOT
  const baselinePath =
    options.baselinePath ?? process.env.QUALITY_RATCHET_BASELINE ?? join(root, "scripts", "quality-baseline.json")
  const scanDirs = options.scanDirs ?? DEFAULT_SCAN_DIRS
  const update = options.update ?? false
  const output: string[] = []

  const files = scanDirs.flatMap((dir) => walk(join(root, dir)))
  const catches = scanEmptyCatches(files, root)
  const anyHits = countAsAny(files, root)
  const unsafeFindings = scanUnsafe(files, root)
  const unsafeCounts = countByRule(unsafeFindings)

  const current: Baseline = {
    "empty-catch-uncommented": catches.uncommented.length,
    "as-any": anyHits.length,
  }
  for (const rule of UNSAFE_RULES) current[rule.id] = unsafeCounts[rule.id] ?? 0

  output.push(`empty catch blocks: ${current["empty-catch-uncommented"]} without an explanation (scanned ${catches.total})`)
  output.push(`as-any: ${current["as-any"]}`)
  for (const rule of UNSAFE_RULES) output.push(`${rule.id}: ${current[rule.id]}`)

  if (update) {
    writeFileSync(baselinePath, JSON.stringify(current, null, 2) + "\n", "utf-8")
    output.push(`Baseline written: ${JSON.stringify(current)}`)
    return { ok: true, updated: true, current, baseline: current, problems: [], findings: unsafeFindings, output }
  }

  const baseline = readBaseline(baselinePath)
  const problems: string[] = []

  if (current["empty-catch-uncommented"] > 0) {
    problems.push(
      `${current["empty-catch-uncommented"]} empty catch block(s) without an explanation:\n` +
        catches.uncommented.map((hit) => `  ${hit.file}:${hit.line}`).join("\n"),
    )
  }
  if (current["as-any"] > baseline["as-any"]) {
    problems.push(`as-any grew from ${baseline["as-any"]} to ${current["as-any"]}`)
  }

  for (const rule of UNSAFE_RULES) {
    const count = current[rule.id] ?? 0
    const allowed = baseline[rule.id] ?? 0
    if (count <= allowed) continue
    const details = unsafeFindings
      .filter((finding) => finding.ruleId === rule.ruleId)
      .map((finding) => `  ${finding.path}:${finding.line} ${finding.message}`)
    problems.push(`${rule.id} grew from ${allowed} to ${count}:\n${details.join("\n")}`)
  }

  output.push(`baseline: ${baselinePath}`)
  return {
    ok: problems.length === 0,
    updated: false,
    current,
    baseline,
    problems,
    findings: unsafeFindings,
    output,
  }
}

if (import.meta.main) {
  const result = runRatchet({ update: process.argv.includes("--update") })
  for (const line of result.output) console.log(line)
  if (!result.ok) {
    console.error("\n❌ quality ratchet failed:\n" + result.problems.join("\n\n"))
    process.exit(1)
  }
  console.log("✅ quality ratchet passed")
}
