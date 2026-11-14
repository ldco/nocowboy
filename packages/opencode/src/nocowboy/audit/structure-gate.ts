/**
 * Structure merge gate: the size ratchet that cannot be bypassed.
 *
 * The structure rules measure files and functions. This module is the gate that
 * compares those measurements with the tracked baseline and fails when any of
 * them grew. `baseline.ts` owns the comparison (stable id plus measured value),
 * so the diff lane (pre-commit, CI pull request) and the full lane apply one
 * rule.
 *
 * Diff mode reads only the changed paths: a file the commit did not touch keeps
 * the magnitude the baseline recorded for it, so a commit pays for its own diff
 * and the gate stays fast enough to block every commit.
 */

import { existsSync } from "node:fs"
import { join } from "node:path"
import { compareFindings, loadBaseline, type BaselineComparison } from "./baseline"
import { isAuditScopePath, listAuditSourceFiles } from "./capability"
import type { AuditFinding } from "./finding"
import { STRUCTURE_BASELINE_PATH } from "./rules/structure"
import { scanStructurePaths } from "./rules/structure-project"
import { selectChangedFiles } from "./merge-gate"

interface StructureGateOptions {
  root: string
  /** Explicit paths (diff lane); omitted scans the whole audit scope. */
  paths?: readonly string[]
  /** Baseline file; defaults to the tracked structure baseline. */
  baselinePath?: string
}

interface StructureGateResult {
  ok: boolean
  /** New or grown findings the baseline does not accept. */
  regressions: AuditFinding[]
  /** Findings accepted at or below the recorded magnitude. */
  accepted: number
  /** Paths this run actually examined, after scope and existence checks. */
  scanned: string[]
  comparison: BaselineComparison
  text: string
}

function inScopePaths(root: string, paths: readonly string[]): string[] {
  const unique = new Set<string>()
  for (const path of paths) {
    if (!isAuditScopePath(path)) continue
    if (!existsSync(join(root, path))) continue
    unique.add(path)
  }
  return [...unique].sort()
}

/** Run the gate; `ok` is false only when the tree outgrew the baseline. */
export async function runStructureGate(options: StructureGateOptions): Promise<StructureGateResult> {
  const root = options.root
  const scanned = inScopePaths(root, options.paths ?? listAuditSourceFiles(root))
  const scan = await scanStructurePaths(root, scanned)
  const baseline = loadBaseline(join(root, options.baselinePath ?? STRUCTURE_BASELINE_PATH))
  const examined = new Set(scanned)
  const comparison = compareFindings(scan.findings, baseline, {
    present: (path) => existsSync(join(root, path)),
    inScope: (path) => examined.has(path),
  })
  const regressions = [...comparison.newFindings].sort(
    (a, b) => a.path.localeCompare(b.path) || a.ruleId.localeCompare(b.ruleId) || a.line - b.line,
  )
  const lines = [
    `structure gate: ${scanned.length} file(s) scanned, ${scan.findings.length} finding(s), ${regressions.length} regression(s)`,
  ]
  for (const finding of regressions) {
    lines.push(`  ${finding.ruleId} ${finding.path}:${finding.line} ${finding.message}`)
  }
  return {
    ok: regressions.length === 0,
    regressions,
    accepted: comparison.legacyFindings.length,
    scanned,
    comparison,
    text: lines.join("\n"),
  }
}

/**
 * A gate lane as the CLI sees it: the diff lane gets an explicit list (staged,
 * a base ref or bare arguments) and the full lane gets the whole audit scope.
 * Resolving the selection here keeps `scripts/audit-ci.ts` a thin entry point
 * and keeps the two lanes on one code path.
 */
interface StructureLaneInput {
  root: string
  /** Whole scope; the diff lane is the default. */
  full?: boolean
  explicit?: readonly string[]
  base?: string
  staged?: boolean
}

export function runStructureLane(input: StructureLaneInput): Promise<StructureGateResult> {
  const paths = input.full
    ? undefined
    : selectChangedFiles({
        root: input.root,
        ...(input.explicit ? { explicit: input.explicit } : {}),
        ...(input.base ? { base: input.base } : {}),
        ...(input.staged ? { staged: true } : {}),
      })
  return runStructureGate({ root: input.root, ...(paths ? { paths } : {}) })
}
