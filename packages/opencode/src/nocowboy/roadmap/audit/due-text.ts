// The conductor-facing text of one due audit run.

import { Autopilot } from "@/nocowboy/session/autopilot"
import { renderReviewQuality } from "@/nocowboy/roadmap/review-quality"
import type { AuditMode, AuditScope } from "@/nocowboy/roadmap/audit-scope"
import type { AuditRun } from "./types"

/** Describe a finished attempt in the mode's own vocabulary. */
export function ranText(result: AuditRun, ranMode: AuditMode, scope: AuditScope): string {
  const text = (() => {
    if (ranMode === "scoped") {
      return result.ok
        ? Autopilot.auditScopedPassedText({
            scope,
            durationMs: result.durationMs,
            directives: result.metrics?.directives ?? 0,
          })
        : Autopilot.auditScopedFailedText({
            scope,
            returned: result.returned,
            reopened: result.reopened ?? [],
            output: result.output,
            timedOut: result.timedOut,
          })
    }
    if (ranMode === "completion") {
      return result.ok
        ? Autopilot.auditCompletionPassedText({
            scope,
            promoted: result.promoted,
            returned: result.returned,
            notPromoted: scope.mergedSinceLast.filter((id) => !result.promoted.includes(id)),
            done: result.done,
            total: result.total,
            durationMs: result.durationMs,
            directives: result.metrics?.directives ?? 0,
          })
        : Autopilot.auditCompletionFailedText({
            scope,
            returned: result.returned,
            reopened: result.reopened ?? [],
            output: result.output,
            timedOut: result.timedOut,
          })
    }
    return result.ok ? Autopilot.auditPassedText(result) : Autopilot.auditFailedText(result)
  })()
  const quality = result.reviewQuality ? `\n\n${renderReviewQuality(result.reviewQuality)}` : ""
  return `${text}${quality}`
}
