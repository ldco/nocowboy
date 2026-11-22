// The whole-roadmap sweep: code audit, verifier, and per-row attribution.

import { emptyTokens } from "@/nocowboy/phase-cost"
import { recordPhase } from "@/nocowboy/phase-cost-store"
import { attribute, mergedRows } from "./full-attribution"
import { head } from "./paths"
import type { Prepared } from "./prepare"
import { checkMergeProofs, type MergeProofCheck } from "./promote"
import type { AuditSkippedDirective, InReviewFailure } from "./types"
import { type CodeAudit, type VerifierRun, codeHalf, foldCodeAudit, reasonOf, reviewedHalf } from "./verifier-half"
import { verdictFor } from "./verifier-cached"

/** Everything the sweep learned, before any promotion is written. */
export interface Sweep {
  result: VerifierRun
  codeAudit: CodeAudit | undefined
  /** A merged row's own directive failed, so it can be returned to work. */
  directiveFailures: InReviewFailure[]
  failedIds: string[]
  /** The failed ids that belong to a merged row. */
  failedInReview: string[]
  failedDone: string[]
  reviewed: any[]
  expected: string[]
  heldForEvidence: string[]
  skipped: AuditSkippedDirective[]
  interrupted: boolean
  interruptedReason: string | undefined
  reason: string
  auditHead: string
  proof: MergeProofCheck
}

/** Report the interruption or the silent failure once, where it is decided. */
function sweepWarnings(input: {
  warnings: string[]
  result: VerifierRun
  codeAudit: CodeAudit | undefined
  expected: string[]
  failedIds: string[]
  directiveFailures: InReviewFailure[]
  interrupted: boolean
  interruptedReason: string | undefined
  directivesCancelled: boolean
}): void {
  const { warnings, result, codeAudit, expected, failedIds, directiveFailures } = input
  if (input.interrupted) {
    const label =
      result.cancelled || input.directivesCancelled ? "cancelled" : result.timedOut ? "timeout" : `exit ${result.code}`
    warnings.push(
      `the roadmap audit was interrupted before it finished (${label}${input.interruptedReason ? `: ${input.interruptedReason}` : ""}); ` +
        `its verdict is incomplete, so no merged item was returned — ${expected.length} item(s) stay merged`,
    )
    return
  }
  if (codeAudit && !codeAudit.ok) {
    warnings.push(
      `the full code audit failed (exit ${codeAudit.exitCode}); no merged item was promoted — fix the audit findings, then audit again`,
    )
    return
  }
  if (!result.ok && failedIds.length === 0 && directiveFailures.length === 0 && expected.length > 0) {
    warnings.push(
      "the roadmap verifier failed without naming a feature and no merged verify directive failed; " +
        `${expected.length} item(s) stay in review`,
    )
  }
}

/** Warn about merge proofs that do not hold; the returns are their own list. */
function proofWarnings(warnings: string[], proof: MergeProofCheck): void {
  if (proof.unproven.length > 0) {
    warnings.push(
      `merged item(s) have no commit in the audited trunk: ${proof.unproven.join(", ")}; they cannot be promoted to done`,
    )
  }
  if (proof.missingArtifact.length > 0) {
    warnings.push(
      `merged item(s) have no merge-audit artifact for their recorded commit: ${proof.missingArtifact.join(", ")}; they cannot be promoted to done`,
    )
  }
  if (proof.waivers.length > 0) {
    warnings.push(
      `sandbox waiver(s) in effect: ${proof.waivers.join(", ")}; these items merged with execution isolation disabled by a human waiver`,
    )
  }
}

function interruptedReasonOf(
  result: VerifierRun,
  cancelled: boolean,
  cancelReason: string | undefined,
  interrupted: boolean,
): string | undefined {
  if (interrupted) {
    if (cancelled) return cancelReason ?? `exit ${result.code}`
    if (result.cancelled && !result.ok) return result.cancelReason ?? `exit ${result.code}`
    if (result.timedOut) return `exit ${result.code}`
    return `exit ${result.code}`
  }
  return undefined
}

/** Run the full sweep: code half, roadmap verifier, merged-row directives. */
export async function sweepFull(prepared: Prepared): Promise<Sweep> {
  const { input, warnings, command, timeoutMs, roadmap } = prepared
  const codeAudit = await codeHalf(prepared)
  input.onProgress?.(`▶ ${command}\n`)
  let result = (
    await verdictFor({
      root: input.root,
      command: command!,
      timeoutMs,
      signal: input.signal,
      onOutput: input.onProgress,
      onProgress: input.onProgress,
    })
  ).result
  recordPhase({ phase: "audit", tokens: emptyTokens(), calls: 1, wallMs: result.durationMs })

  const reviewed = mergedRows(roadmap)
  const attribution = attribute(result, reviewed)
  const { expected, failedIds, failedInReview, failedDone, interrupted, verifyReviewed } = attribution

  let directiveFailures: InReviewFailure[] = []
  let heldForEvidence: string[] = []
  let skipped: AuditSkippedDirective[] = []
  let directivesCancelled = false
  let directivesCancelReason: string | undefined
  if (verifyReviewed) {
    const half = await reviewedHalf(prepared, reviewed, result)
    directiveFailures = half.verified.failures
    heldForEvidence = [...half.held]
    skipped = half.verified.skipped
    directivesCancelled = half.verified.cancelled
    directivesCancelReason = half.verified.cancelReason
    result = half.folded
  }
  result = foldCodeAudit(result, codeAudit)

  const stopped = interrupted || directivesCancelled
  const interruptedReason = interruptedReasonOf(result, directivesCancelled, directivesCancelReason, stopped)
  sweepWarnings({
    warnings,
    result,
    codeAudit,
    expected,
    failedIds,
    directiveFailures,
    interrupted: stopped,
    interruptedReason,
    directivesCancelled,
  })

  const auditHead = head(input.root)
  const proof = checkMergeProofs(input.root, reviewed as any[])
  proofWarnings(warnings, proof)

  return {
    result,
    codeAudit,
    directiveFailures,
    failedIds,
    failedInReview,
    failedDone,
    reviewed,
    expected,
    heldForEvidence,
    skipped,
    interrupted: stopped,
    interruptedReason,
    reason: reasonOf({ result, failedIds, directiveFailures, codeAudit }),
    auditHead,
    proof,
  }
}
