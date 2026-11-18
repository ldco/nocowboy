// Writing the whole-roadmap verdict: settle reviews, sync tasks, attach plans.

import { attachRemediation, settleReviews } from "@/nocowboy/roadmap/archive"
import { escalateRemediationPending } from "./escalation"
import type { Sweep } from "./full-sweep"
import type { FullVerdict } from "./full-verdict"
import type { Prepared } from "./prepare"
import { syncLinkedTasks } from "./task-sync"
import type { AuditSkippedDirective } from "./types"

interface FullSettlement {
  settled: Awaited<ReturnType<typeof settleReviews>>
  /** Items whose merge proof does not hold. */
  unproven: string[]
  skipped: AuditSkippedDirective[]
}

/** Which merged rows the failing sweep may return; an interruption returns none. */
function returnOnlyOf(sweep: Sweep): string[] | undefined {
  if (sweep.result.ok) return undefined
  if (sweep.interrupted) return []
  if (sweep.directiveFailures.length > 0) return sweep.directiveFailures.map((item) => item.id)
  if (sweep.failedIds.length > 0) return sweep.failedInReview
  return []
}

/** Persist the verdict for every merged row and file the repair plans. */
export async function settleFull(prepared: Prepared, sweep: Sweep, built: FullVerdict): Promise<FullSettlement> {
  const { input, warnings } = prepared
  const { reopen, remediationPlans } = built
  warnings.push(...reopen.warnings)
  if (!reopen.ok) warnings.push(`could not re-open failing feature(s): ${reopen.error ?? "unknown error"}`)

  const unproven = [...sweep.proof.unproven, ...sweep.proof.missingArtifact]
  const settled = settleReviews(input.root, built.verdict, {
    returnOnly: returnOnlyOf(sweep),
    ...(unproven.length > 0 ? { reject: unproven } : {}),
    ...(sweep.heldForEvidence.length > 0 ? { hold: sweep.heldForEvidence } : {}),
  })
  if (!settled.ok) warnings.push(`could not settle reviews: ${settled.error ?? "unknown error"}`)
  warnings.push(...settled.warnings)
  await syncLinkedTasks({
    root: input.root,
    closed: settled.promoted,
    reopened: reopen.reopened,
    warnings,
  })

  // A merged row with no directive was never audited: the sweep had nothing to
  // run for it. Report it next to the directives that could not be executed, so
  // "322 features verified" can never hide rows that were only counted.
  const skipped: AuditSkippedDirective[] = sweep.skipped.map((item) => ({ ...item }))
  for (const id of settled.skipped) {
    skipped.push({
      id,
      directive: "verify[]",
      reason: "merged without a verify directive — nothing to audit, not promoted",
    })
  }
  if (settled.skipped.length > 0) {
    warnings.push(
      `${settled.skipped.length} merged feature(s) not audited (no verify directive): ${settled.skipped.join(", ")}`,
    )
  }

  // Merged items the audit failed (their own directive failed, or their merge
  // proof is not in the trunk) get the same repair plan.
  const needsRemediation = [...settled.returned, ...unproven].filter((id) => remediationPlans.has(id))
  if (needsRemediation.length > 0) {
    const attached = attachRemediation(input.root, needsRemediation, remediationPlans)
    if (!attached.ok) warnings.push(`could not attach the repair plan: ${attached.error ?? "unknown error"}`)
    else if (attached.updated.length > 0) warnings.push(`repair plan attached to: ${attached.updated.join(", ")}`)
    warnings.push(...attached.warnings)
    await escalateRemediationPending(input.root, input.sessionID)
  }
  return { settled, unproven, skipped }
}
