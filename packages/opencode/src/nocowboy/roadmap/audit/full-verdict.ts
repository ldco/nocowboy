// The whole-roadmap verdict: blame, repair plans, and the re-open of done work.

import { reopenFeatures, type ReviewAudit } from "@/nocowboy/roadmap/archive"
import { depsOf } from "@/nocowboy/roadmap/audit-scope"
import { type FailedDirective, parseFailureBlocks, planRemediation } from "@/nocowboy/roadmap/remediation"
import type { Sweep } from "./full-sweep"
import type { Prepared } from "./prepare"

export interface FullVerdict {
  verdict: ReviewAudit
  reason: string
  /** Repair plan per feature the audit failed. */
  remediationPlans: Map<string, ReturnType<typeof planRemediation>>
  reopen: ReturnType<typeof reopenFeatures>
}

/** The repair plan for a merged row whose proof is missing from the trunk. */
function proofPlan(args: {
  id: string
  feature: any
  dependents: number
  reason: string
  failed: FailedDirective[]
}): ReturnType<typeof planRemediation> {
  return planRemediation({
    feature: args.feature,
    failed: args.failed,
    reason: args.reason,
    dependents: args.dependents,
  })
}

/** Record the repair plan for every item this sweep failed. */
function planFailures(args: {
  failuresByFeature: ReturnType<typeof parseFailureBlocks>
  featureById: Map<string, any>
  dependents: Map<string, number>
  failedDone: string[]
  failedInReview: string[]
  reason: string
  proof: Sweep["proof"]
}): Map<string, ReturnType<typeof planRemediation>> {
  const { failuresByFeature, featureById, dependents, failedDone, failedInReview, reason, proof } = args
  const plans = new Map<string, ReturnType<typeof planRemediation>>()
  for (const id of [...failedDone, ...failedInReview]) {
    plans.set(
      id,
      planRemediation({
        feature: featureById.get(id),
        failed: failuresByFeature.get(id) ?? [],
        reason,
        dependents: dependents.get(id) ?? 0,
      }),
    )
  }
  for (const id of proof.unproven) {
    plans.set(
      id,
      proofPlan({
        id,
        feature: featureById.get(id),
        dependents: dependents.get(id) ?? 0,
        reason: `merged_sha is not in the audited HEAD`,
        failed: [{ type: "cmd", target: "git merge-base --is-ancestor <merged_sha> HEAD" }],
      }),
    )
  }
  for (const id of proof.missingArtifact) {
    plans.set(
      id,
      proofPlan({
        id,
        feature: featureById.get(id),
        dependents: dependents.get(id) ?? 0,
        reason: `no merge-audit artifact proves the recorded merge`,
        failed: [{ type: "file", target: `docs/attestations/merge-audits/${id}.json` }],
      }),
    )
  }
  return plans
}

/** Build the verdict and the repair plan for every item this sweep failed. */
export function buildFullVerdict(prepared: Prepared, sweep: Sweep): FullVerdict {
  const { input, scope, command, roadmap } = prepared
  const { result, failedDone, failedInReview, auditHead, reason } = sweep
  const verdict: ReviewAudit = {
    ok: result.ok,
    at: new Date().toISOString(),
    ...(auditHead ? { head: auditHead } : {}),
    ...(command ? { command } : {}),
    mode: "full",
    scope: {
      features: scope.features,
      mergedSinceLast: scope.mergedSinceLast,
      dependents: scope.dependents,
      reason: scope.reason,
    },
    ...(result.ok ? {} : { error: reason }),
  }

  // Every audit failure gets a repair plan, not a note. The verifier names the
  // failed directive; the classifier routes a design/spec failure to the
  // architect/planner and a code/test failure to the worker, always ending at
  // the reviewer. The auto conductor dispatches that sequence from the
  // continuation, so a re-opened feature cannot be "reported and forgotten".
  const reasonStdout = result.stdout.trim().length > 0 ? result.stdout : result.output
  const failuresByFeature = parseFailureBlocks(reasonStdout)
  const features: any[] = (roadmap.json as any)?.features ?? []
  const featureById = new Map<string, any>(
    features.filter((feature: any) => typeof feature?.id === "string").map((feature: any) => [feature.id, feature]),
  )
  const dependents = new Map<string, number>()
  for (const feature of features) {
    for (const dep of depsOf(feature)) dependents.set(dep, (dependents.get(dep) ?? 0) + 1)
  }
  const remediationPlans = planFailures({
    failuresByFeature,
    featureById,
    dependents,
    failedDone,
    failedInReview,
    reason,
    proof: sweep.proof,
  })
  const reopen =
    failedDone.length > 0
      ? reopenFeatures(input.root, failedDone, reason, undefined, remediationPlans)
      : { ok: true, reopened: [] as string[], warnings: [] as string[] }
  return { verdict, reason, remediationPlans, reopen }
}
