// One verify directive of one feature: the proof a merged row must carry.

import { statusOf } from "@/nocowboy/roadmap/audit-scope"
import { hasRunnableVerify } from "@/nocowboy/roadmap/verify"
import { emptyTokens } from "@/nocowboy/phase-cost"
import { recordPhase } from "@/nocowboy/phase-cost-store"
import { tail } from "./paths"
import type { InReviewFailure } from "./types"
import type { VerifierRunResult } from "./verifier-process"
import { flakeNote, verdictFor } from "./verifier-cached"

/**
 * A merged row with no runnable proof can never be promoted: "done" would be a
 * status nobody can verify (the 2026-11-06 false-positive gate).
 *
 * Only a real finish merge is gated: `review.merged_sha` is its proof. Legacy
 * `done` rows normalized to merged have no merged_sha and are re-verified by
 * the project verifier instead — gating them would reopen the whole finished
 * archive for missing proofs it never had.
 */
export function missingProofFailure(id: string, feature: any): InReviewFailure | undefined {
  const mergedSha = (feature as { review?: { merged_sha?: unknown } })?.review?.merged_sha
  const realMerge = typeof mergedSha === "string" && mergedSha.length > 0
  if (!realMerge || hasRunnableVerify(feature)) return undefined
  return {
    id,
    text: [
      `FAIL ${id}`,
      `merged feature "${id}" has no runnable verify directive — add at least one proof (file, grep, test, typecheck or cmd) to docs/roadmap.json before it can be promoted to done`,
    ].join("\n"),
  }
}

type DirectiveOutcome =
  | { kind: "ok" }
  | { kind: "cancelled"; reason: string }
  | { kind: "failed"; timedOut: boolean; failure: InReviewFailure }

/** Run one compiled command, recording its cost and reading its verdict. */
export async function runFeatureDirective(args: {
  root: string
  id: string
  command: string
  status: ReturnType<typeof statusOf>
  timeoutMs: number
  signal: AbortSignal | undefined
  onProgress: ((line: string) => void) | undefined
  cache: Map<string, VerifierRunResult> | undefined
}): Promise<DirectiveOutcome> {
  const verdict = await verdictFor({
    root: args.root,
    command: args.command,
    timeoutMs: args.timeoutMs,
    signal: args.signal,
    onOutput: args.onProgress,
    onProgress: args.onProgress,
    cache: args.cache,
  })
  const verified = verdict.result
  if (!verdict.cached) {
    recordPhase({ phase: "audit", tokens: emptyTokens(), calls: 1, wallMs: verified.durationMs })
  }
  if (verified.ok) return { kind: "ok" }
  // A cancelled run, or one killed by a signal (OOM, external kill, exit 128+n),
  // did not produce a verdict. Do not record it as a failure of the feature:
  // the audit would throw away work nobody disproved.
  if (verified.cancelled || (verified.code > 128 && verified.code <= 192)) {
    return { kind: "cancelled", reason: verified.cancelReason || `exit ${verified.code}` }
  }
  const label = args.status === "merged" ? "merged feature" : "feature"
  return {
    kind: "failed",
    timedOut: verified.timedOut,
    failure: {
      id: args.id,
      directive: args.command,
      text: [
        `${label} "${args.id}" failed its verify directive: ${args.command}`,
        `exit: ${verified.code}${verified.timedOut ? " (timeout)" : ""}`,
        tail(verified.output, 40),
        ...(verdict.flake ? [flakeNote()] : []),
      ].join("\n"),
    },
  }
}
