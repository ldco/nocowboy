// Blaming a merged row from the verifier's own report, before any writes.

import { MERGED_STATUS, normalizeStatus } from "@/nocowboy/roadmap/status"
import { scanFailedIds } from "./directives"
import type { VerifierRun } from "./verifier-half"

/** The merged rows of the plan, in plan order. */
export function mergedRows(roadmap: { json: unknown }): any[] {
  const json = roadmap.json as any
  const features = Array.isArray(json?.features) ? json.features : []
  return features.filter((feature: any) => normalizeStatus(feature?.status) === MERGED_STATUS)
}

/** The verifier died instead of reaching a verdict (cancel/timeout/SIGKILL). */
export function verifierInterrupted(result: VerifierRun): boolean {
  if (result.ok) return false
  if (result.timedOut || result.cancelled) return true
  // 128+n is a signal kill: the verifier itself died, so its output ended
  // wherever the kill landed and it never reached a verdict.
  return result.code > 128 && result.code <= 192
}

/** Whether the merged rows' own directives can be attributed honestly. */
export function shouldVerifyReviewed(
  reviewed: any[],
  result: VerifierRun,
  failedIds: string[],
  interrupted: boolean,
): boolean {
  if (reviewed.length === 0) return false
  if (result.ok) return true
  return !interrupted && failedIds.length === 0
}

interface Attribution {
  expected: string[]
  failedIds: string[]
  failedInReview: string[]
  failedDone: string[]
  interrupted: boolean
  verifyReviewed: boolean
}

/**
 * Attribute the verifier's verdict to merged rows.
 *
 * Attribution must come from the verifier's own report, captured before any
 * merged directive appends its failure text below. stdout is the report;
 * stderr is appended last and under `bash -lc` starts with shell-init noise
 * from a broken profile, so it is only a fallback when stdout is empty.
 */
export function attribute(result: VerifierRun, reviewed: any[]): Attribution {
  const expected = reviewed
    .map((feature: any) => feature.id)
    .filter((id: unknown): id is string => typeof id === "string")
  const reviewedIds = new Set(expected)
  const failedIds = result.ok ? [] : scanFailedIds(result.stdout, result.output)
  const interrupted = verifierInterrupted(result)
  return {
    expected,
    failedIds,
    failedInReview: failedIds.filter((id) => reviewedIds.has(id)),
    failedDone: failedIds.filter((id) => !reviewedIds.has(id)),
    interrupted,
    verifyReviewed: shouldVerifyReviewed(reviewed, result, failedIds, interrupted),
  }
}
