#!/usr/bin/env bun
/**
 * Reject a worktree-assembled audit baseline in pre-commit / CI.
 *
 * Compares the committed (HEAD) baseline with the incoming one and fails when
 * an entry was removed although its file exists in the trunk but not in this
 * tree. That is the signature of a baseline regenerated in a linked worktree
 * without ignored sources — the 1.23.0 regression this feature closes.
 *
 * Usage:
 *   bun scripts/audit-baseline-guard.ts            # working tree vs HEAD
 *   bun scripts/audit-baseline-guard.ts --staged   # index vs HEAD (pre-commit)
 */

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import {
  AUDIT_BASELINES,
  AUDIT_BASELINE_VERSION,
  parseBaseline,
  type AuditBaseline,
} from "../packages/opencode/src/nocowboy/audit/baseline"
import { detectAbsentPrunes, renderGuardViolations } from "../packages/opencode/src/nocowboy/audit/baseline-guard"
import { defaultGitRunner, resolveRepositoryAuthority } from "../packages/opencode/src/nocowboy/audit/repository"

const EMPTY: AuditBaseline = { version: AUDIT_BASELINE_VERSION, findings: [] }
const staged = process.argv.includes("--staged")
const root = process.cwd()
const git = defaultGitRunner

function gitShow(ref: string): string | undefined {
  const result = git(["show", ref], root)
  return result.ok ? result.output : undefined
}

function readNext(path: string): AuditBaseline {
  const text = staged ? gitShow(`:${path}`) : (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf-8") : undefined)
  return text === undefined ? EMPTY : parseBaseline(text)
}

const authority = resolveRepositoryAuthority(root, git)
const trunk = authority.trunk ?? authority.root
const presentInTree = (path: string) => existsSync(join(root, path))
const presentInTrunk = (path: string) => existsSync(join(trunk, path))

let failed = false
for (const path of Object.values(AUDIT_BASELINES)) {
  const previousText = gitShow(`HEAD:${path}`)
  if (previousText === undefined) continue
  let previous: AuditBaseline
  let next: AuditBaseline
  try {
    previous = parseBaseline(previousText)
    next = readNext(path)
  } catch (error) {
    console.error(`audit baseline guard: cannot parse ${path}: ${error instanceof Error ? error.message : String(error)}`)
    failed = true
    continue
  }
  const violations = detectAbsentPrunes({ previous, next, presentInTree, presentInTrunk })
  if (violations.length > 0) {
    console.error(renderGuardViolations(path, violations))
    failed = true
  }
}

if (failed) {
  process.exit(1)
}
console.log("audit baseline guard: OK (no entries dropped for files invisible to this tree)")
