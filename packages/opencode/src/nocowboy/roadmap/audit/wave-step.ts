// One feature of a completion wave: verify it, then settle its row.

import { reopenFeatures, settleReviews } from "@/nocowboy/roadmap/archive"
import { statusOf } from "@/nocowboy/roadmap/audit-scope"
import { planRemediation } from "@/nocowboy/roadmap/remediation"
import { waveVerdict } from "./promote"
import type { AuditInput, InReviewFailure } from "./types"
import type { WaveState } from "./completion-final"
import { verifyFeature } from "./verify-feature"
import { runVerifier } from "./verifier-run"

/** What every step of a wave shares. */
export interface WaveContext {
  input: AuditInput
  timeoutMs: number
  auditHead: string
  doneInScope: Set<string>
  /** Items whose merge proof does not hold. */
  rejected: Set<string>
  /** Items accepted by the verifier but held for missing batch-review evidence. */
  holds: readonly string[]
  plans: Map<string, ReturnType<typeof planRemediation>>
  addPlan: (failure: InReviewFailure) => void
  cache: Map<string, Awaited<ReturnType<typeof runVerifier>>>
  state: WaveState
}

/** Settle one merged row: promote it, return it, or hold it for evidence. */
function settleMerged(ctx: WaveContext, id: string, at: string, ok: boolean, reason: string): void {
  const { state, input } = ctx
  // A merge proof that is not in the trunk is returned even when its own
  // directives pass: `done` would claim code the audited HEAD does not have.
  const settled = settleReviews(input.root, waveVerdict({ ok, at, head: ctx.auditHead, id, reason }), {
    only: [id],
    promote: true,
    archive: false,
    returnOnly: ok ? [] : [id],
    ...(ctx.rejected.has(id) ? { reject: [id] } : {}),
    ...(ctx.holds.includes(id) ? { hold: [id] } : {}),
  })
  if (!settled.ok) {
    state.settleOk = false
    state.warnings.push(`could not settle scoped reviews: ${settled.error ?? "unknown error"}`)
  }
  state.promoted.push(...settled.promoted)
  state.returned.push(...settled.returned)
  state.held.push(...settled.held)
  state.warnings.push(...settled.warnings)
}

/** Re-open a done row that no longer passes, so the conductor fixes it. */
function reopenDone(ctx: WaveContext, id: string, reason: string): void {
  const { state, input } = ctx
  const result = reopenFeatures(input.root, [id], reason, undefined, ctx.plans)
  if (!result.ok) {
    state.settleOk = false
    state.warnings.push(`could not re-open failing feature(s): ${result.error ?? "unknown error"}`)
  }
  state.reopened.push(...result.reopened)
  state.warnings.push(...result.warnings)
}

/** Verify one feature and write its verdict; the caller owns checkpoints. */
export async function waveStep(ctx: WaveContext, id: string, feature: any): Promise<void> {
  const { input, state } = ctx
  const at = new Date().toISOString()
  const isMerged = statusOf(feature) === "merged"
  const verified = await verifyFeature({
    root: input.root,
    feature,
    timeoutMs: ctx.timeoutMs,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.onProgress ? { onProgress: input.onProgress } : {}),
    cache: ctx.cache,
  })
  state.directivesRun += verified.directives
  state.failures.push(...verified.failures)
  state.skipped.push(...verified.skipped)
  for (const failure of verified.failures) ctx.addPlan(failure)
  state.processed += 1
  if (verified.cancelled) {
    state.interrupted = true
    state.interruptedReason = verified.cancelReason ?? "the verifier did not reach a verdict"
    return
  }
  const featureOk = verified.failures.length === 0
  const reason = verified.failures.map((failure) => failure.text).join("\n")

  if (isMerged) {
    settleMerged(ctx, id, at, featureOk, reason)
    return
  }
  if (!ctx.doneInScope.has(id) || featureOk) return
  reopenDone(ctx, id, reason)
}
