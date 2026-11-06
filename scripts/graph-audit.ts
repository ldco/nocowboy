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
 *   bun scripts/graph-audit.ts --update   # accept the current findings
 *
 * Run `--update` in the trunk (or any tree containing the untracked
 * `packaging/mcp-servers/**` sources). A clean git worktree lacks them, so it
 * would prune their entries from the baseline and the trunk then reports them
 * as new findings.
 */

import { join } from "node:path"
import {
  AUDIT_BASELINE_PATH,
  compareFindings,
  createBaseline,
  loadBaseline,
  writeBaseline,
} from "../packages/opencode/src/nocowboy/audit/baseline"
import { renderGraphAuditText, runGraphAudit } from "../packages/opencode/src/nocowboy/audit/rules/graph"

const root = join(import.meta.dir, "..")
const baselinePath = join(root, AUDIT_BASELINE_PATH)
const update = process.argv.includes("--update")

const result = await runGraphAudit(root)

if (update) {
  const baseline = writeBaseline(baselinePath, result.findings)
  console.log(renderGraphAuditText(result))
  console.log(`\n✅ baseline written: ${baselinePath} (${baseline.findings.length} entries)`)
  process.exit(0)
}

const comparison = compareFindings(result.findings, loadBaseline(baselinePath))
console.log(renderGraphAuditText(result, comparison))
if (comparison.fixed.length > 0) {
  console.log(`\nbaseline entries that no longer occur: ${comparison.fixed.length} (lower the baseline with --update)`)
}
if (!comparison.ok) {
  console.error(`\n❌ graph audit found ${comparison.newFindings.length} new finding(s)`)
  process.exit(1)
}
console.log("\n✅ graph audit passed: no new findings")
