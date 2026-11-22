// The scope-wide gates a completion wave reads once, before any feature runs.

import { depsOf } from "@/nocowboy/roadmap/audit-scope"
import { batchEvidenceGate, type RoadmapFeature } from "@/nocowboy/roadmap/archive"
import { planRemediation } from "@/nocowboy/roadmap/remediation"
import type { InReviewFailure } from "./types"
import { checkMergeProofs, type MergeProofCheck } from "./promote"

interface CompletionGates {
  proof: MergeProofCheck
  /** Items whose merge proof does not hold: returned even when their own directives pass. */
  rejected: Set<string>
  batchReviewEvidence: ReturnType<typeof batchEvidenceGate>
  plans: Map<string, ReturnType<typeof planRemediation>>
  addPlan: (failure: InReviewFailure) => void
}

/**
 * The gates that apply to the whole scope are read once, not per feature: a
 * merge proof or a batch-review ledger cannot change mid-wave.
 */
export function completionGates(args: {
  root: string
  rows: any[]
  mergedInScope: string[]
  byId: Map<string, any>
  warnings: string[]
}): CompletionGates {
  const { root, mergedInScope, byId, warnings } = args
  const proof = checkMergeProofs(
    root,
    mergedInScope.map((id) => byId.get(id)).filter((feature): feature is any => feature !== undefined),
  )
  if (proof.unproven.length > 0) {
    warnings.push(
      `merged item(s) have no commit in the audited trunk: ${proof.unproven.join(", ")}; they cannot be promoted to done`,
    )
  }
  if (proof.missingArtifact.length > 0) {
    warnings.push(
      `merged item(s) have no merge-audit artifact for their recorded commit: ${proof.missingArtifact.join(", ")}; they cannot be promoted to done`,
    )
  }
  if (proof.waivers.length > 0) {
    warnings.push(
      `sandbox waiver(s) in effect: ${proof.waivers.join(", ")}; these items merged with execution isolation disabled by a human waiver`,
    )
  }
  const rejected = new Set([...proof.unproven, ...proof.missingArtifact])
  const batchReviewEvidence = batchEvidenceGate(
    mergedInScope.map((id) => byId.get(id)).filter((row): row is RoadmapFeature => row !== undefined),
  )
  if (!batchReviewEvidence.ok) {
    warnings.push(
      `merged item(s) have no recorded batch-review verdict: ${batchReviewEvidence.unproven.join(", ")}; ` +
        `they cannot be promoted to done. ${batchReviewEvidence.reason}`,
    )
  }

  const dependents = new Map<string, number>()
  for (const row of args.rows) {
    for (const dep of depsOf(row)) dependents.set(dep, (dependents.get(dep) ?? 0) + 1)
  }
  const plans = new Map<string, ReturnType<typeof planRemediation>>()
  const addPlan = (failure: InReviewFailure) => {
    if (plans.has(failure.id)) return
    plans.set(
      failure.id,
      planRemediation({
        feature: byId.get(failure.id),
        failed: failure.directive
          ? [{ type: "cmd", target: failure.directive, detail: failure.text, output: failure.text }]
          : [],
        reason: failure.text,
        dependents: dependents.get(failure.id) ?? 0,
      }),
    )
  }
  for (const id of rejected) {
    if (plans.has(id)) continue
    plans.set(
      id,
      planRemediation({
        feature: byId.get(id),
        failed: [{ type: "cmd", target: "git merge-base --is-ancestor <merged_sha> HEAD" }],
        reason: proof.unproven.includes(id)
          ? "merged_sha is not in the audited HEAD"
          : "no merge-audit artifact proves the recorded merge",
        dependents: dependents.get(id) ?? 0,
      }),
    )
  }
  return { proof, rejected, batchReviewEvidence, plans, addPlan }
}
