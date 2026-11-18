// Selection, verdict and settlement for the dependency-boundary audit.

import { settleReviews, type ReviewAudit } from "@/nocowboy/roadmap/archive"
import { readRoadmapFile } from "./paths"
import { depsOf, idOf as scopeId, statusOf, type AuditMode, type AuditScope } from "@/nocowboy/roadmap/audit-scope"
import { planRemediation } from "@/nocowboy/roadmap/remediation"
import type { InReviewFailure } from "./types"

interface ScopedSelection {
  byId: Map<string, any>
  selected: any[]
  mergedInScope: string[]
  doneInScope: string[]
}

/** The rows this boundary covers, split by the status that decides their handling. */
export function scopedSelection(rows: any[], scope: AuditScope): ScopedSelection {
  const byId = new Map<string, any>()
  for (const row of rows) {
    const id = scopeId(row)
    if (id) byId.set(id, row)
  }
  return {
    byId,
    selected: scope.features.map((id) => byId.get(id)).filter((feature): feature is any => feature !== undefined),
    mergedInScope: scope.features.filter((id) => statusOf(byId.get(id)) === "merged"),
    doneInScope: scope.features.filter((id) => statusOf(byId.get(id)) === "done"),
  }
}

/** The early-signal verdict a scoped run records. */
export function scopedVerdict(input: {
  ok: boolean
  interrupted: boolean
  head: string
  mode: AuditMode
  scope: AuditScope
  reason: string
}): ReviewAudit {
  const { ok, interrupted, head, mode, scope, reason } = input
  return {
    ok,
    at: new Date().toISOString(),
    ...(head ? { head } : {}),
    command: `${mode} verify (${scope.features.length} feature(s))`,
    mode,
    scope: {
      features: scope.features,
      mergedSinceLast: scope.mergedSinceLast,
      dependents: scope.dependents,
      reason: scope.reason,
    },
    ...(ok || interrupted ? {} : { error: reason }),
  }
}

/** Repair plans for the scope members that failed. */
export function scopedPlans(
  rows: any[],
  failures: InReviewFailure[],
  byId: Map<string, any>,
): Map<string, ReturnType<typeof planRemediation>> {
  const dependents = new Map<string, number>()
  for (const row of rows) {
    for (const dep of depsOf(row)) dependents.set(dep, (dependents.get(dep) ?? 0) + 1)
  }
  const plans = new Map<string, ReturnType<typeof planRemediation>>()
  for (const failure of failures) {
    if (plans.has(failure.id)) continue
    plans.set(
      failure.id,
      planRemediation({
        feature: byId.get(failure.id),
        failed: failure.directive ? [{ type: "cmd", target: failure.directive }] : [],
        reason: failure.text,
        dependents: dependents.get(failure.id) ?? 0,
      }),
    )
  }
  return plans
}

/** Record the early signal for the merged rows; only a false merge is returned. */
export function scopedSettle(args: {
  root: string
  verdict: ReviewAudit
  mergedInScope: string[]
  failedIds: Set<string>
  interrupted: boolean
}): ReturnType<typeof settleReviews> {
  const { root, verdict, mergedInScope, failedIds, interrupted } = args
  if (mergedInScope.length === 0) {
    return { ok: true, promoted: [], returned: [], held: [], skipped: [], warnings: [] }
  }
  // Only the failing merged rows are returned; a sibling that passed keeps its
  // early-signal verdict — a scoped audit never promotes.
  const returnOnly = interrupted ? [] : [...failedIds].filter((id) => mergedInScope.includes(id))
  return settleReviews(root, verdict, { only: mergedInScope, promote: false, returnOnly })
}

/**
 * Plan the repair and settle the boundary in one step: a scoped FAIL is
 * actionable work, never just a reported number.
 */
export async function scopedRecord(args: {
  root: string
  verdict: ReviewAudit
  selection: ScopedSelection
  failedIds: Set<string>
  interrupted: boolean
  failures: InReviewFailure[]
  warnings: string[]
}): Promise<{
  settled: Awaited<ReturnType<typeof settleReviews>>
  plans: Map<string, ReturnType<typeof planRemediation>>
}> {
  const plans = scopedPlans(args.selection.selected, args.failures, args.selection.byId)
  const settled = await scopedSettle({
    root: args.root,
    verdict: args.verdict,
    mergedInScope: args.selection.mergedInScope,
    failedIds: args.failedIds,
    interrupted: args.interrupted,
  })
  if (!settled.ok) args.warnings.push(`could not settle scoped reviews: ${settled.error ?? "unknown error"}`)
  args.warnings.push(...settled.warnings)
  for (const id of settled.skipped) {
    args.warnings.push(`${id}: not promoted — merged without a verify directive (nothing was audited)`)
  }
  return { settled, plans }
}
