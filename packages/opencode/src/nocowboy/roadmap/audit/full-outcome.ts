// Persisting and reporting the result of a whole-roadmap sweep.

import { Autopilot } from "@/nocowboy/session/autopilot"
import type { settleReviews } from "@/nocowboy/roadmap/archive"
import { countDirectives, type ScopeFeature } from "@/nocowboy/roadmap/audit-scope"
import * as FullAudit from "@/nocowboy/audit/full-report"
import type { Sweep } from "./full-sweep"
import type { FullQuality } from "./full-quality"
import { recordAuditMetrics } from "./metrics"
import { commitReviewMetadata } from "./promote"
import { readRoadmapFile } from "./paths"
import type { Prepared } from "./prepare"
import type { AuditRun, AuditSkippedDirective } from "./types"

/** Whether this run writes the durable completion report at all. */
function writesReport(input: Prepared["input"], interrupted: boolean): boolean {
  if (interrupted) return false
  if (input.fullReport === false) return false
  return (input.scope ?? "all") === "all"
}

/** Run the report sink and turn its outcome into the recorded shape. */
async function runReport(input: Prepared["input"], quality: FullQuality): Promise<NonNullable<AuditRun["fullReport"]>> {
  // The completion report is the durable artifact of a finished roadmap run.
  // It is 0 LLM: the roadmap verifier plus the deterministic scan plus the
  // review verdicts already recorded for the run. The code audit (agents) is
  // the separate `project-audit` entry point; running it here would spend
  // tokens on every completion and still not be the batch semantics.
  // A cancelled or errored audit writes nothing.
  const runner = input.fullReportRunner ?? FullAudit.runFullAuditReport
  try {
    const built = await runner({
      root: input.root,
      audit: false,
      completion: true,
      ...(quality.reviewQuality ? { review: quality.reviewQuality } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.onProgress ? { onProgress: input.onProgress } : {}),
    })
    return built.ok
      ? { ok: true, ...(built.path ? { path: built.path } : {}) }
      : { ok: false, ...(built.error ? { error: built.error } : {}) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** The durable artifact of a finished roadmap run (0 LLM, scan-only). */
async function completionReport(
  prepared: Prepared,
  quality: FullQuality,
  interrupted: boolean,
): Promise<AuditRun["fullReport"]> {
  if (!writesReport(prepared.input, interrupted)) return undefined
  const report = await runReport(prepared.input, quality)
  if (!report.ok) {
    prepared.warnings.push(`the completion audit report was not written: ${report.error ?? "unknown error"}`)
  }
  return report
}

/** A PASS must move every item it claims to have verified. */
function promotionOk(
  result: Sweep["result"],
  settled: Awaited<ReturnType<typeof settleReviews>>,
  expected: string[],
  warnings: string[],
): boolean {
  if (!result.ok || !settled.ok) {
    if (result.ok)
      warnings.push(
        "the verifier passed but the review state could not be written; reporting FAIL to avoid a false promotion",
      )
    return false
  }
  // Rows with no directive are reported as skipped, not as missing: there was
  // nothing to verify, so a PASS cannot be blamed for not promoting them.
  const missing = expected.filter((id: string) => !settled.promoted.includes(id) && !settled.skipped.includes(id))
  if (missing.length === 0) return true
  warnings.push(
    `audit promotion invariant violated: the verifier passed but these merged item(s) were not promoted: ${missing.join(", ")}. ` +
      "This is a harness failure, not a code failure; the audit is reported as FAIL so the state cannot silently diverge.",
  )
  return false
}

/** Commit the metadata the run moved, when it moved any. */
function commitOutcome(
  root: string,
  result: Sweep["result"],
  settled: Awaited<ReturnType<typeof settleReviews>>,
  reopened: string[],
  warnings: string[],
): void {
  if (settled.promoted.length === 0 && settled.returned.length === 0 && reopened.length === 0) return
  const message = result.ok
    ? `docs(roadmap): audit passed — promote ${settled.promoted.length} reviewed feature(s) to done`
    : `docs(roadmap): audit failed — ${settled.returned.length} failed (kept merged; only a false merge is requeued)` +
      (reopened.length > 0 ? `, re-open ${reopened.length} done feature(s) for a fix` : "")
  const committed = commitReviewMetadata(root, message)
  if (!committed.ok) warnings.push(`could not commit the audit result: ${committed.error ?? "unknown error"}`)
  else if (committed.warning) warnings.push(committed.warning)
}

/** Write the verdict, the report and the final counters; return the run. */
export async function finishFull(args: {
  prepared: Prepared
  sweep: Sweep
  settled: Awaited<ReturnType<typeof settleReviews>>
  reopened: string[]
  skipped: AuditSkippedDirective[]
  quality: FullQuality
}): Promise<AuditRun> {
  const { prepared, sweep, settled, reopened, skipped, quality } = args
  const { input, warnings, scope, command, rows, summary } = prepared
  const { result, codeAudit, auditHead, interrupted, interruptedReason, expected } = sweep

  // A PASS must move every item it claims to have verified. Silence here is
  // how the 2026-11-04 audit returned PASS with `promoted: []` and nothing moved.
  const ok = promotionOk(result, settled, expected, warnings)
  commitOutcome(input.root, result, settled, reopened, warnings)

  const fullReport = await completionReport(prepared, quality, interrupted)

  // Recompute after promotion/archiving: the reported done count must be the
  // state the audit actually accepted, not the pre-transition snapshot.
  const after = readRoadmapFile(input.root)
  const finalSummary = after.error ? summary : Autopilot.roadmapSummaryFrom(after.json)
  const metrics = recordAuditMetrics(input.root, {
    mode: "full",
    scopeSize: scope.features.length,
    directives: countDirectives(rows as ScopeFeature[], scope.features),
    durationMs: result.durationMs,
  })
  return {
    ok,
    command,
    head: auditHead,
    mode: "full",
    scope,
    metrics,
    skipped,
    done: finalSummary.done,
    total: finalSummary.total,
    inProgress: finalSummary.inProgress,
    exitCode: result.code,
    timedOut: result.timedOut,
    ...(interrupted ? { interrupted: true, ...(interruptedReason ? { interruptedReason } : {}) } : {}),
    output: result.output,
    durationMs: result.durationMs,
    ...(codeAudit ? { codeAudit: { command: codeAudit.command, ok: codeAudit.ok, exitCode: codeAudit.exitCode } } : {}),
    ...(fullReport ? { fullReport } : {}),
    ...(quality.reviewQuality ? { reviewQuality: quality.reviewQuality } : {}),
    ...(quality.qualityTicket ? { qualityTicket: quality.qualityTicket } : {}),
    promoted: settled.promoted,
    returned: settled.returned,
    ...(settled.held.length > 0 ? { held: settled.held } : {}),
    reopened,
    warnings,
  }
}
