#!/usr/bin/env bun
/**
 * Graph audit runner and baseline ratchet.
 *
 * The four deterministic graph rules (cycles, layer violations, dead exports,
 * unreachable symbols) are baseline-guarded: the reviewed baseline records the
 * legacy findings by stable id, and a run fails only when it finds an id that is
 * not in the baseline.
 *
 * Usage:
 *   bun scripts/graph-audit.ts            # verify (exit 1 on a new finding)
 *   bun scripts/graph-audit.ts --update   # union-update the baseline
 *
 * The authoritative command is `nocowboy audit baseline --graph ...`; it also
 * refuses a linked worktree. This script stays as a thin, dependency-free
 * local entry point and follows the same rules: `--update` only adds, and an
 * entry whose file is absent from this tree is "unseen", never "fixed".
 */

import { existsSync } from "node:fs"
import { join } from "node:path"
import {
  AUDIT_BASELINE_PATH,
  compareFindings,
  loadBaseline,
  mergeBaseline,
  saveBaseline,
} from "../packages/opencode/src/nocowboy/audit/baseline"
import { renderGraphAuditText, runGraphAudit } from "../packages/opencode/src/nocowboy/audit/rules/graph"

const root = join(import.meta.dir, "..")
const baselinePath = join(root, AUDIT_BASELINE_PATH)
const update = process.argv.includes("--update")

const result = await runGraphAudit(root)
const baseline = loadBaseline(baselinePath)

if (update) {
  const merged = mergeBaseline(result.findings, baseline)
  const saved = saveBaseline(baselinePath, merged.baseline)
  console.log(renderGraphAuditText(result))
  console.log(
    `\n✅ baseline written: ${baselinePath} (${saved.findings.length} entries, ${merged.added.length} added, ${merged.preserved.length} preserved)`,
  )
  process.exit(0)
}

const comparison = compareFindings(result.findings, baseline, { present: (path) => existsSync(join(root, path)) })
console.log(renderGraphAuditText(result, comparison))
if (comparison.unseen.length > 0) {
  console.log(
    `\nbaseline entries whose files are absent from this tree (kept, not fixed): ${comparison.unseen.length}`,
  )
}
if (comparison.fixed.length > 0) {
  console.log(`\nbaseline entries that no longer occur: ${comparison.fixed.length} (remove with audit baseline --graph --prune)`)
}
if (!comparison.ok) {
  console.error(`\n❌ graph audit found ${comparison.newFindings.length} new finding(s)`)
  process.exit(1)
}
console.log("\n✅ graph audit passed: no new findings")
