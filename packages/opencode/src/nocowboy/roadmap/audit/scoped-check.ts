// Repairing what a boundary audit found, and running its directives.

import { attachRemediation, reopenFeatures } from "@/nocowboy/roadmap/archive"
import { escalateRemediationPending } from "./escalation"
import { planRemediation } from "@/nocowboy/roadmap/remediation"
import { syncLinkedTasks } from "./task-sync"
import { verifyFeatureDirectives } from "./verify-feature"

/** Re-open the failing done rows and attach a repair plan to every returned one. */
export async function scopedRepair(args: {
  root: string
  sessionID: string | undefined
  doneInScope: string[]
  failedIds: Set<string>
  interrupted: boolean
  reason: string
  plans: Map<string, ReturnType<typeof planRemediation>>
  returned: string[]
  warnings: string[]
}): Promise<{ ok: boolean; reopened: string[] }> {
  const { root, doneInScope, failedIds, interrupted, reason, plans, returned, warnings } = args
  const failedDone = interrupted ? [] : [...failedIds].filter((id) => doneInScope.includes(id))
  const reopen =
    failedDone.length > 0
      ? reopenFeatures(root, failedDone, reason, undefined, plans)
      : { ok: true, reopened: [] as string[], warnings: [] as string[] }
  warnings.push(...reopen.warnings)
  if (!reopen.ok) warnings.push(`could not re-open failing feature(s): ${reopen.error ?? "unknown error"}`)
  await syncLinkedTasks({ root, reopened: reopen.reopened, warnings })

  const needsRemediation = [...returned, ...reopen.reopened].filter((id) => plans.has(id))
  if (needsRemediation.length > 0) {
    const attached = attachRemediation(root, needsRemediation, plans)
    if (!attached.ok) warnings.push(`could not attach the repair plan: ${attached.error ?? "unknown error"}`)
    else if (attached.updated.length > 0) warnings.push(`repair plan attached to: ${attached.updated.join(", ")}`)
    warnings.push(...attached.warnings)
    await escalateRemediationPending(root, args.sessionID)
  }
  return { ok: reopen.ok, reopened: reopen.reopened }
}

/** The boundary's own directive run, with its early-signal verdict inputs. */
export async function scopedVerify(args: {
  root: string
  features: any[]
  timeoutMs: number
  signal: AbortSignal | undefined
  onProgress: ((line: string) => void) | undefined
  warnings: string[]
  mergedCount: number
}): Promise<{
  verified: Awaited<ReturnType<typeof verifyFeatureDirectives>>
  failedIds: Set<string>
  interrupted: boolean
  interruptedReason: string | undefined
  ok: boolean
  reason: string
}> {
  const verified = await verifyFeatureDirectives({
    root: args.root,
    features: args.features,
    timeoutMs: args.timeoutMs,
    signal: args.signal,
    onProgress: args.onProgress,
  })
  const failedIds = new Set(verified.failures.map((failure) => failure.id))
  const interrupted = verified.cancelled
  const interruptedReason = interrupted ? verified.cancelReason : undefined
  const ok = !interrupted && verified.failures.length === 0
  if (interrupted) {
    args.warnings.push(
      `the roadmap audit was interrupted before it finished (${interruptedReason ?? "the verifier did not reach a verdict"}); ` +
        `its verdict is incomplete, so no merged item was returned — ${args.mergedCount} item(s) stay merged`,
    )
  }
  const reason = verified.failures.map((failure) => failure.text).join("\n")
  return { verified, failedIds, interrupted, interruptedReason, ok, reason }
}
