// Writing a boundary audit's result down and reporting its counters.

import { Autopilot } from "@/nocowboy/session/autopilot"
import { countDirectives, type AuditMode, type AuditScope, type ScopeFeature } from "@/nocowboy/roadmap/audit-scope"
import { recordAuditMetrics } from "./metrics"
import { readRoadmapFile } from "./paths"
import { commitReviewMetadata } from "./promote"
import type { AuditRun } from "./types"
import type { settleReviews } from "@/nocowboy/roadmap/archive"

/** Commit the early signal (or the failure), and state the boundary invariant. */
export function commitScoped(args: {
  root: string
  mode: AuditMode
  ok: boolean
  mergedInScope: string[]
  settled: Awaited<ReturnType<typeof settleReviews>>
  reopened: string[]
  warnings: string[]
}): void {
  const { root, mode, ok, mergedInScope, settled, reopened, warnings } = args
  if (mergedInScope.length > 0 || settled.returned.length > 0 || reopened.length > 0 || settled.promoted.length > 0) {
    const message = ok
      ? `docs(roadmap): scoped audit passed — record early signal for ${mergedInScope.length} merged feature(s)`
      : `docs(roadmap): ${mode} audit failed — ${settled.returned.length} failed (kept merged; only a false merge is requeued)` +
        (reopened.length > 0 ? `, re-open ${reopened.length} done feature(s)` : "")
    const committed = commitReviewMetadata(root, message)
    if (!committed.ok) warnings.push(`could not commit the ${mode} audit result: ${committed.error ?? "unknown error"}`)
    else if (committed.warning) warnings.push(committed.warning)
  }
  if (settled.promoted.length > 0) {
    // Invariant: a boundary audit must never promote. Reaching this is a
    // harness bug, so report FAIL instead of a false promotion.
    warnings.push("scoped audit promotion invariant violated: a scoped PASS must not promote merged work")
  }
  warnings.push(
    "scoped audit is an early boundary signal; merged work is promoted by the completion audit at the end of the run",
  )
}

/** The boundary run's result, with its post-write counters. */
export function scopedRun(args: {
  root: string
  mode: AuditMode
  scope: AuditScope
  rows: any[]
  summary: Autopilot.RoadmapSummary
  verified: { skipped: AuditRun["skipped"]; timedOut: boolean; failures: Array<{ text: string }> }
  settled: Awaited<ReturnType<typeof settleReviews>>
  reopen: { ok: boolean; reopened: string[] }
  ok: boolean
  interrupted: boolean
  interruptedReason: string | undefined
  head: string
  command: string | undefined
  reason: string
  started: number
  warnings: string[]
}): AuditRun {
  const { root, mode, scope, rows, summary, verified, settled, reopen, ok, interrupted } = args
  const after = readRoadmapFile(root)
  const finalSummary = after.error ? summary : Autopilot.roadmapSummaryFrom(after.json)
  const durationMs = Date.now() - args.started
  const metrics = recordAuditMetrics(root, {
    mode,
    scopeSize: scope.features.length,
    directives: countDirectives(rows as ScopeFeature[], scope.features),
    durationMs,
  })
  return {
    ok: ok && settled.ok && reopen.ok && settled.promoted.length === 0,
    command: args.command,
    head: args.head,
    mode,
    scope,
    metrics,
    skipped: verified.skipped,
    done: finalSummary.done,
    total: finalSummary.total,
    inProgress: finalSummary.inProgress,
    exitCode: ok ? 0 : 1,
    timedOut: verified.timedOut,
    ...(interrupted
      ? { interrupted: true, ...(args.interruptedReason ? { interruptedReason: args.interruptedReason } : {}) }
      : {}),
    output: args.reason,
    durationMs,
    promoted: settled.promoted,
    returned: settled.returned,
    ...(reopen.reopened.length > 0 ? { reopened: reopen.reopened } : {}),
    warnings: args.warnings,
  }
}

/** Assemble the boundary run's result from its already-computed parts. */
export function scopedResult(args: {
  input: { root: string }
  mode: AuditMode
  scope: AuditScope
  rows: any[]
  summary: Autopilot.RoadmapSummary
  check: {
    verified: { skipped: AuditRun["skipped"]; timedOut: boolean; failures: Array<{ text: string }> }
    interrupted: boolean
    interruptedReason: string | undefined
    ok: boolean
    reason: string
  }
  settled: Awaited<ReturnType<typeof settleReviews>>
  reopen: { ok: boolean; reopened: string[] }
  head: string
  command: string | undefined
  started: number
  warnings: string[]
}): AuditRun {
  return scopedRun({
    root: args.input.root,
    mode: args.mode,
    scope: args.scope,
    rows: args.rows,
    summary: args.summary,
    verified: args.check.verified,
    settled: args.settled,
    reopen: args.reopen,
    ok: args.check.ok,
    interrupted: args.check.interrupted,
    interruptedReason: args.check.interruptedReason,
    head: args.head,
    command: args.command,
    reason: args.check.reason,
    started: args.started,
    warnings: args.warnings,
  })
}
