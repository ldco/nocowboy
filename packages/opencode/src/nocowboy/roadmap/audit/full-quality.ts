// Reviewer quality after a whole-roadmap sweep: escaped defects and precision.

import {
  loadReviewQuality,
  openReviewQualityTicket,
  recordEscapedDefect,
  summarizeReviewQuality,
  type QualityTicketResult,
  type ReviewQualitySummary,
} from "@/nocowboy/roadmap/review-quality"
import type { Sweep } from "./full-sweep"
import { tail } from "./paths"
import type { Prepared } from "./prepare"

export interface FullQuality {
  reviewQuality: ReviewQualitySummary | undefined
  qualityTicket: QualityTicketResult | undefined
}

/**
 * Reviewer quality: completion-audit is the escaped-defect source. A merged item the
 * audit returns was accepted by review and failed later — that is exactly the
 * defect a stamped APPROVED lets through. Record it against the run, then
 * measure precision; below threshold the guard opens a durable ticket
 * instead of passing silently.
 */
export function recordFullQuality(prepared: Prepared, sweep: Sweep, returned: readonly string[]): FullQuality {
  const { input, warnings } = prepared
  if (!input.run) return { reviewQuality: undefined, qualityTicket: undefined }
  const runId = input.run
  try {
    const before = summarizeReviewQuality({ run: runId, events: loadReviewQuality(input.root, runId).events })
    const accepted = new Set(before.acceptedItems)
    // Only a CODE failure is a review escape. An item returned because its
    // merge proof is missing was let down by the harness, not approved over
    // a defect; counting it against reviewer precision would be dishonest.
    const codeFailures = new Set<string>([
      ...sweep.failedInReview,
      ...sweep.directiveFailures.map((failure) => failure.id),
    ])
    const finding = tail(sweep.result.output.trim() ? sweep.result.output : sweep.reason, 6)
    for (const id of new Set(returned)) {
      if (!accepted.has(id) || !codeFailures.has(id)) continue
      const escaped = recordEscapedDefect({ root: input.root, run: runId, item: id, source: "audit", finding })
      if (!escaped.ok)
        warnings.push(`review quality: could not record the escaped defect for "${id}": ${escaped.error}`)
    }
    const log = loadReviewQuality(input.root, runId)
    const reviewQuality = summarizeReviewQuality({ run: runId, events: log.events, invalid: log.invalid })
    const qualityTicket = openReviewQualityTicket({ root: input.root, summary: reviewQuality })
    if (qualityTicket.error) warnings.push(`review quality: ${qualityTicket.error}`)
    else if (qualityTicket.opened) {
      warnings.push(`reviewer precision is below threshold; opened ${qualityTicket.path}`)
    }
    return { reviewQuality, qualityTicket }
  } catch (error) {
    warnings.push(`review quality could not be evaluated: ${error instanceof Error ? error.message : String(error)}`)
    return { reviewQuality: undefined, qualityTicket: undefined }
  }
}
