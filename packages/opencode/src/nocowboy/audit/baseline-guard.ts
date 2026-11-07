/**
 * Pre-commit / CI guard for the audit baselines.
 *
 * Union `--update` makes a worktree scan harmless, but an old `--prune` (or a
 * hand edit) can still delete entries for files the current tree cannot see —
 * exactly the 1.23.0 failure. The guard compares the incoming baseline with the
 * committed one and rejects a removal when the file is absent from the current
 * tree but present in the trunk: that removal could only have come from a
 * partial scan.
 *
 * Pure: the caller supplies both path predicates and both baselines.
 */

import type { AuditBaseline } from "./baseline"

interface BaselineGuardInput {
  /** Baseline at the comparison ref (HEAD). */
  previous: AuditBaseline
  /** Baseline being committed (index or working tree). */
  next: AuditBaseline
  /** Repository-relative file presence in the current tree. */
  presentInTree: (path: string) => boolean
  /** Repository-relative file presence in the trunk. */
  presentInTrunk: (path: string) => boolean
}

interface BaselineGuardViolation {
  id: string
  ruleId: string
  path: string
  reason: "removed-while-absent-from-this-tree"
}

/**
 * Entries removed from the baseline whose file exists in the trunk but not in
 * the tree being committed. An entry removed because the file was deleted in
 * the trunk too is a legitimate prune and is not reported.
 */
export function detectAbsentPrunes(input: BaselineGuardInput): BaselineGuardViolation[] {
  const nextIds = new Set(input.next.findings.map((entry) => entry.id))
  const violations: BaselineGuardViolation[] = []
  for (const entry of input.previous.findings) {
    if (nextIds.has(entry.id)) continue
    if (input.presentInTree(entry.path)) continue
    if (!input.presentInTrunk(entry.path)) continue
    violations.push({
      id: entry.id,
      ruleId: entry.ruleId,
      path: entry.path,
      reason: "removed-while-absent-from-this-tree",
    })
  }
  violations.sort((left, right) => left.id.localeCompare(right.id))
  return violations
}

/** Human-readable violation block for the hook output. */
export function renderGuardViolations(
  baselinePath: string,
  violations: readonly BaselineGuardViolation[],
): string {
  const lines = [`audit baseline guard: ${baselinePath} dropped entries it could not see`]
  for (const violation of violations) {
    lines.push(`  ${violation.id} ${violation.ruleId} ${violation.path}`)
  }
  lines.push("  regenerate with `nocowboy audit baseline --<kind> --update --root <trunk>`; prune only in the trunk")
  return lines.join("\n")
}
