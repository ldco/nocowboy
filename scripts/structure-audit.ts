#!/usr/bin/env bun
/**
 * Structure audit runner — file size, function size, cyclomatic complexity.
 *
 * File length covers every audited source file; function metrics need a
 * structured AST (TS/JS/TSX/JSX). The tracked baseline
 * (`scripts/audit-structure-baseline.json`) accepts legacy findings by stable
 * id, so this run fails only on an id the baseline does not already accept.
 *
 * Updates go through the authoritative command, which annotates every added
 * entry and refuses a linked worktree that cannot see ignored sources:
 *   bun run --cwd packages/opencode src/index.ts audit baseline --structure --update --reason "<why>"
 *
 * Usage:
 *   bun scripts/structure-audit.ts
 */

import { existsSync } from "node:fs"
import { join } from "node:path"
import { compareFindings, loadBaseline } from "../packages/opencode/src/nocowboy/audit/baseline"
import { STRUCTURE_BASELINE_PATH } from "../packages/opencode/src/nocowboy/audit/rules/structure"
import { scanStructureProject } from "../packages/opencode/src/nocowboy/audit/rules/structure-project"
import { renderStructureAuditText } from "../packages/opencode/src/nocowboy/audit/rules/structure-report"

const root = join(import.meta.dir, "..")
const result = await scanStructureProject(root)
const baseline = loadBaseline(join(root, STRUCTURE_BASELINE_PATH))
const comparison = compareFindings(result.findings, baseline, { present: (path) => existsSync(join(root, path)) })

console.log(renderStructureAuditText(result, comparison))
if (comparison.unseen.length > 0) {
  console.log(`\nbaseline entries whose files are absent from this tree (kept, not fixed): ${comparison.unseen.length}`)
}
if (comparison.fixed.length > 0) {
  console.log(`\nbaseline entries that no longer occur: ${comparison.fixed.length} (prune with audit baseline --structure --prune)`)
}
if (!comparison.ok) {
  console.error(`\n❌ structure audit found ${comparison.newFindings.length} new finding(s)`)
  process.exit(1)
}
console.log("\n✅ structure audit passed: no new findings")
