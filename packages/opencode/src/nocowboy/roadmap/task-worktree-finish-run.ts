/**
 * The finish pipeline: one ordered list of stages, each with an explicit input
 * and output.
 *
 * This module is the only place that knows the order. Every stage in
 * `task-worktree-finish-*` knows its own step and nothing else, so a change to
 * one refusal or one rollback is a change to one small file instead of an edit
 * inside an 840-line function.
 */

import path from "node:path"
import { mergeArtifactRelativePath } from "./merge-artifact"
import { prepareFinish } from "./task-worktree-finish-prepare"
import { commitWorkStage, gateStage } from "./task-worktree-finish-work"
import { auditGateStage, docsStage } from "./task-worktree-finish-docs"
import { rebaseStage, reanchorStage } from "./task-worktree-finish-rebase"
import { verifyStage } from "./task-worktree-finish-verify"
import { auditMergedStage, mergeStage } from "./task-worktree-finish-merge"
import { cleanupStage, proofStage, successResult } from "./task-worktree-finish-proof"
import { archiveStage, metadataStage, promoteRun } from "./task-worktree-finish-promote"
import type { FinishDeps, FinishInput, FinishResult } from "./task-worktree-finish-types"

export async function runFinish(input: FinishInput, deps: FinishDeps): Promise<FinishResult> {
  const pre = await prepareFinish(input, deps)
  if (!pre.ok) return pre.result
  const base = pre.run

  // The stage's own work is committed first: a later refusal keeps it.
  const work = await commitWorkStage(base, deps)
  if (!work.ok) return work.result

  const gated = await gateStage(base, deps)
  if (!gated.ok) return gated.result

  const docs = await docsStage(
    base,
    { restorePreReview: gated.restorePreReview, movedToReview: gated.movedToReview },
    work.committed,
    deps,
  )
  if (!docs.ok) return docs.result

  const gateAudited = await auditGateStage(docs.run, deps)
  if (!gateAudited.ok) return gateAudited.result

  const rebased = await rebaseStage(gateAudited.run, deps)
  if (!rebased.ok) return rebased.result

  const reviewed = await reanchorStage(rebased.run, deps)
  if (!reviewed.ok) return reviewed.result

  const verified = await verifyStage(reviewed.run, deps)
  if (!verified.ok) return verified.result

  const merged = await mergeStage(verified.run, deps)
  if (!merged.ok) return merged.result

  const audited = await auditMergedStage(merged.run, deps)
  if (!audited.ok) return audited.result

  const proof = await proofStage(audited.run, deps)
  if (!proof.ok) return proof.result

  const promoted = await promoteRun(proof.run, deps)
  if (!promoted.ok) return promoted.result

  const archived = archiveStage(proof.run)
  const proofPath = path.join(proof.run.root, mergeArtifactRelativePath(proof.run.id))
  const metadata = await metadataStage(proof.run, { changed: promoted.changed, archived, proofPath })
  if (!metadata.ok) return metadata.result

  await cleanupStage(proof.run)
  return successResult(proof.run)
}
