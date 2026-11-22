// Running the verify directives of the merged rows in the trunk.

import { statusOf } from "@/nocowboy/roadmap/audit-scope"
import { idOf as scopeId } from "@/nocowboy/roadmap/audit-scope"
import { compileVerify } from "@/nocowboy/roadmap/verify"
import { directivesOf, tierOf, type VerifyTier } from "@/nocowboy/roadmap/verify-tier"
import { describeDirective } from "./directives"
import type { AuditSkippedDirective, InReviewFailure, VerifyFeatureResult } from "./types"
import { missingProofFailure, runFeatureDirective } from "./verify-directive"
import { abortReason, runVerifier } from "./verifier-run"

/**
 * Run the verify directives of ONE feature in the trunk.
 *
 * `verifyFeatureDirectives` is the thin loop over this; the completion wave
 * calls it per feature so a promotion can be settled (and written to disk)
 * before the next feature starts. Cancellation is never a failure of the
 * feature: it returns `cancelled` with the reason and adds no failure.
 */
export async function verifyFeature(input: {
  root: string
  feature: any
  timeoutMs: number
  signal?: AbortSignal
  onProgress?: (line: string) => void
  /**
   * Identical commands run once per `run()`. A wave verifies many features in
   * one call, and a shared directive (e.g. the project typecheck) must not be
   * paid for N times.
   */
  cache?: Map<string, Awaited<ReturnType<typeof runVerifier>>>
  /**
   * Which proofs this run owns. The audit runs `stage` per feature; the union of
   * `release` directives runs once per audit (ADR-031 D1) and is not repeated
   * here.
   */
  tier?: VerifyTier
}): Promise<VerifyFeatureResult> {
  const id = scopeId(input.feature) ?? ""
  const status = statusOf(input.feature)
  const result: VerifyFeatureResult = {
    id,
    failures: [],
    skipped: [],
    directives: 0,
    timedOut: false,
    cancelled: false,
  }
  // An abort is not evidence against a feature: stop instead of recording the
  // cancellation as a failed directive.
  if (input.signal?.aborted) {
    return { ...result, cancelled: true, cancelReason: abortReason(input.signal) }
  }
  const missingProof = missingProofFailure(id, input.feature)
  if (missingProof) {
    result.directives += 1
    result.failures.push(missingProof)
    return result
  }
  // Batch-review evidence is NOT a verify directive: a merge that lacks it is a
  // promotion-evidence gap, not a code failure. It is evaluated by
  // `batchEvidenceGate` and settled as `held` — the row stays `merged` until an
  // explicit waiver, so a metadata gap can never blame the code or start rework.
  const tier = input.tier ?? "stage"
  const verify = directivesOf(input.feature).filter((entry) => tierOf(entry) === tier)
  for (const entry of verify) {
    const compiled = compileVerify({ verify: [entry] })
    if (!compiled.ok) {
      result.skipped.push({ id, directive: describeDirective(entry), reason: compiled.error })
      continue
    }
    let failed = false
    for (const command of compiled.commands) {
      result.directives += 1
      input.onProgress?.(`▶ verify ${id}: ${command.cmd}\n`)
      const outcome = await runFeatureDirective({
        root: input.root,
        id,
        command: command.cmd,
        status,
        timeoutMs: input.timeoutMs,
        signal: input.signal,
        onProgress: input.onProgress,
        cache: input.cache,
      })
      if (outcome.kind === "ok") continue
      if (outcome.kind === "cancelled") return { ...result, cancelled: true, cancelReason: outcome.reason }
      result.timedOut = result.timedOut || outcome.timedOut
      result.failures.push(outcome.failure)
      failed = true
      // One failing directive is enough to blame this item; keep checking the
      // other features so the audit returns exactly the broken ones.
      break
    }
    if (failed) break
  }
  return result
}

/**
 * Run the verify directives of the given features in the trunk.
 *
 * This is the only honest source of blame for a merged item: the project
 * verifier usually checks `done` features only, and a verifier that dies mid-run
 * (SIGKILL/OOM, exit 137) never reaches the failing feature at all. The audit
 * never returns an item to `in_progress` without this evidence or a
 * `FAIL <id>` line naming that exact item.
 *
 * Directives that cannot run in-process (`agent`/`overseer`/`reviewer`, or a
 * malformed entry) are not silently dropped: they are returned in `skipped` so
 * the verdict lists what it did not prove.
 */
export async function verifyFeatureDirectives(input: {
  root: string
  features: any[]
  timeoutMs: number
  signal?: AbortSignal
  onProgress?: (line: string) => void
  cache?: Map<string, Awaited<ReturnType<typeof runVerifier>>>
  tier?: VerifyTier
}): Promise<{
  failures: InReviewFailure[]
  timedOut: boolean
  cancelled: boolean
  cancelReason?: string
  skipped: AuditSkippedDirective[]
  directives: number
}> {
  const failures: InReviewFailure[] = []
  const skipped: AuditSkippedDirective[] = []
  let timedOut = false
  let directives = 0
  if (input.signal?.aborted) {
    return {
      failures,
      timedOut,
      cancelled: true,
      cancelReason: abortReason(input.signal),
      skipped,
      directives,
    }
  }
  for (const feature of input.features) {
    const one = await verifyFeature({
      root: input.root,
      feature,
      timeoutMs: input.timeoutMs,
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.onProgress ? { onProgress: input.onProgress } : {}),
      ...(input.cache ? { cache: input.cache } : {}),
      ...(input.tier ? { tier: input.tier } : {}),
    })
    failures.push(...one.failures)
    skipped.push(...one.skipped)
    directives += one.directives
    timedOut = timedOut || one.timedOut
    if (one.cancelled) {
      return {
        failures,
        timedOut,
        cancelled: true,
        ...(one.cancelReason ? { cancelReason: one.cancelReason } : {}),
        skipped,
        directives,
      }
    }
  }
  return { failures, timedOut, cancelled: false, skipped, directives }
}
