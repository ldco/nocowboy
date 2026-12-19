type VerdictPhaseUpdate = {
  phase: "review" | "approve"
  state: "failed" | "done"
  status: "in_progress" | "in_review"
  blockedReason?: string
}

/**
 * The phase writes a reviewer's verdict implies.
 *
 * The verdict tool writes the review section, the review-quality log and the
 * merge queue, but it recorded no phase at all, so `roadmap metrics` showed
 * review/approve as "not run" and an item could be merged while the report said
 * nothing was approved. Measured 2026-11-25: 8 merged items, `approve 0`,
 * `items 0 completed` — a report that contradicts the artifacts, which is worse
 * than no report.
 */
export function verdictPhaseUpdates(verdict: "APPROVED" | "REJECTED"): VerdictPhaseUpdate[] {
  // A rejection ends the review phase without approving anything: the same
  // worker resumes, so the row is back to in_progress rather than waiting.
  if (verdict === "REJECTED") {
    return [{ phase: "review", state: "failed", status: "in_progress", blockedReason: "reviewer rejected the item" }]
  }
  return [
    { phase: "review", state: "done", status: "in_review" },
    { phase: "approve", state: "done", status: "in_review" },
  ]
}
