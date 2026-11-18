// Baseline comparison and detector summaries: the "before" side of the shrink
// section, read from a git revision when a reference is supplied.

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import {
  AUDIT_BASELINES,
  compareFindings,
  loadBaseline,
  type AuditBaseline,
  type AuditBaselineKind,
} from "../../baseline"
import { evaluateReleaseBudget, type BaselineNotes, type ReleaseBudgetResult } from "../../baseline-notes"
import { buildShrinkReport } from "../../shrink-report"
import { defaultGitText } from "../../markdown"
import type { AuditFinding } from "../../finding"
import type { DetectorSummary } from "../types/report"
import type { ReleaseReportDeps } from "../types/options"

const PACKAGE_VERSION_PATH = "packages/opencode/package.json"
const KINDS: readonly AuditBaselineKind[] = ["graph", "workflow", "boundary"]

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf-8")) as T
}

export function readReleaseVersion(root: string): string {
  const path = join(root, PACKAGE_VERSION_PATH)
  if (!existsSync(path)) throw new Error(`cannot determine the release version: ${PACKAGE_VERSION_PATH} is missing`)
  const manifest = readJson<{ version?: unknown }>(path)
  const version = typeof manifest.version === "string" ? manifest.version.trim() : ""
  if (version === "") throw new Error(`cannot determine the release version: ${PACKAGE_VERSION_PATH} has no version`)
  return version
}

export function baselineAtRef(
  root: string,
  kind: AuditBaselineKind,
  ref: string | undefined,
  git: ReleaseReportDeps["gitText"] = defaultGitText,
): AuditBaseline {
  if (!ref) return loadBaseline(join(root, AUDIT_BASELINES[kind]))
  const text = (git ?? defaultGitText)(["show", `${ref}:${AUDIT_BASELINES[kind]}`], root)
  if (text === undefined) throw new Error(`cannot read ${AUDIT_BASELINES[kind]} at ${ref}`)
  const parsed = JSON.parse(text) as { version?: number; findings?: AuditBaseline["findings"] }
  if (parsed.version !== 1 || !Array.isArray(parsed.findings)) {
    throw new Error(`baseline ${AUDIT_BASELINES[kind]} at ${ref} has an unsupported shape`)
  }
  return { version: 1, findings: [...parsed.findings] }
}

export function summarizeDetectors(input: {
  root: string
  current: Partial<Record<AuditBaselineKind, readonly AuditFinding[]>>
  baselineRef?: string
  notes?: BaselineNotes
  now: Date
  git?: ReleaseReportDeps["gitText"]
}): DetectorSummary[] {
  const present = (path: string): boolean => existsSync(join(input.root, path))
  const counts: Partial<Record<AuditBaselineKind, number>> = {}
  const summaries: DetectorSummary[] = []
  for (const kind of KINDS) {
    const before = baselineAtRef(input.root, kind, input.baselineRef, input.git)
    const after = loadBaseline(join(input.root, AUDIT_BASELINES[kind]))
    const comparison = compareFindings(input.current[kind] ?? [], before, { present })
    counts[kind] = after.findings.length
    summaries.push({
      kind,
      before: before.findings.length,
      after: after.findings.length,
      fixed: comparison.fixed.length,
      new: comparison.newFindings.length,
      unseen: comparison.unseen.length,
      shrink: buildShrinkReport({
        kind,
        baseline: before,
        fixedIds: comparison.fixed,
        ...(input.notes ? { notes: input.notes } : {}),
        ...(input.notes?.budget ? { budget: input.notes.budget } : {}),
        now: input.now,
      }),
    })
  }
  if (input.notes?.budget) {
    const budgets = evaluateReleaseBudget(input.notes.budget, counts, KINDS)
    for (const summary of summaries) {
      summary.budget = budgets.find((budget) => budget.kind === summary.kind)
    }
  }
  return summaries
}
