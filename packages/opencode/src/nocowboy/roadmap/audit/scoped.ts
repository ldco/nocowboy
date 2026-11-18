// Scoped audit: the dependency-boundary check that never promotes.

import { Autopilot } from "@/nocowboy/session/autopilot"
import type { ReviewAudit } from "@/nocowboy/roadmap/archive"
import type { AuditMode, AuditScope } from "@/nocowboy/roadmap/audit-scope"
import { head } from "./paths"
import { scopedRepair, scopedVerify } from "./scoped-check"
import { commitScoped, scopedResult } from "./scoped-outcome"
import { scopedRecord, scopedSelection, scopedVerdict } from "./scoped-parts"
import type { AuditInput, AuditRun } from "./types"

/**
 * Scoped audit: the dependency boundary check.
 *
 * It verifies exactly the computed scope's own directives, records the early
 * signal and never runs the whole-project verifier or promotes anything.
 * `runCompletionWave` is the promoting counterpart.
 */
export async function runScoped(args: {
  input: AuditInput
  rows: any[]
  scope: AuditScope
  timeoutMs: number
  warnings: string[]
  summary: Autopilot.RoadmapSummary
}): Promise<AuditRun> {
  const { input, scope } = args
  const mode: AuditMode = "scoped"
  const warnings = [...args.warnings]
  const started = Date.now()
  const selection = scopedSelection(args.rows, scope)
  const auditHead = head(input.root)
  const check = await scopedVerify({
    root: input.root,
    features: selection.selected,
    timeoutMs: args.timeoutMs,
    signal: input.signal,
    onProgress: input.onProgress,
    warnings,
    mergedCount: selection.mergedInScope.length,
  })
  const { verified, failedIds, interrupted, interruptedReason, ok, reason } = check
  const verdict: ReviewAudit = scopedVerdict({
    ok,
    interrupted,
    head: auditHead,
    mode,
    scope,
    reason,
  })

  const { settled, plans } = await scopedRecord({
    root: input.root,
    verdict,
    selection,
    failedIds,
    interrupted,
    failures: verified.failures,
    warnings,
  })

  const reopen = await scopedRepair({
    root: input.root,
    sessionID: input.sessionID,
    doneInScope: selection.doneInScope,
    failedIds,
    interrupted,
    reason,
    plans,
    returned: settled.returned,
    warnings,
  })

  commitScoped({
    root: input.root,
    mode,
    ok,
    mergedInScope: selection.mergedInScope,
    settled,
    reopened: reopen.reopened,
    warnings,
  })
  return scopedResult({
    input,
    mode,
    scope,
    rows: args.rows,
    summary: args.summary,
    check,
    settled,
    reopen,
    head: auditHead,
    command: verdict.command,
    started,
    warnings,
  })
}
