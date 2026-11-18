import { verifyMergeArtifact, composeArtifact, readReviewSection, readVerifySection, validateReviewForApproval, writeMergeArtifact } from "../merge-artifact"
import { readSandboxRecord } from "@/nocowboy/sandbox/store"
import { failure, git, type Ctx } from "../task-worktree-git"
import { sandboxSection } from "./sandbox-section"

/** What building a merge proof needs from the reconcile pass. */
export interface ProofSink {
  root: string
  ctx: Ctx
  warnings: string[]
  proven: string[]
}

type ProofResult = { ok: true } | { ok: false; error: string }

/**
 * Rebuild the proof for a merge that landed before `finish` could write the
 * artifact (crash between the ff-merge and the artifact write).
 *
 * Reconcile must not invent proof: it may only compose the artifact from the
 * reviewer's staged verdict and the verify result `finish` recorded for the
 * SAME tree. Without both, the merge stays unproven and the item is not moved.
 */
export async function writeReconciledProof(sink: ProofSink, id: string, branch: string, mergedSha: string): Promise<ProofResult> {
  const { ctx, root } = sink
  const headResult = await git(ctx, root, ["rev-parse", "HEAD"], "HEAD trunk", { quiet: true })
  const treeResult = await git(ctx, root, ["rev-parse", "HEAD^{tree}"], "Дерево trunk", { quiet: true })
  if (!headResult.ok || !treeResult.ok) {
    return { ok: false, error: failure(headResult.ok ? treeResult : headResult, "git rev-parse failed") }
  }
  const head = headResult.stdout.trim()
  const tree = treeResult.stdout.trim()
  const staged = readReviewSection(root, id)
  if (!staged.ok) return { ok: false, error: staged.error }
  const approval = validateReviewForApproval(staged.section)
  if (!approval.ok) return { ok: false, error: approval.error }
  if (staged.section.reviewed_tree !== tree) {
    return {
      ok: false,
      error: `the review covered tree ${staged.section.reviewed_tree.slice(0, 12)}, not the merged tree ${tree.slice(0, 12)}`,
    }
  }
  const verified = readVerifySection(root, id)
  if (!verified.ok) return { ok: false, error: verified.error }
  if (verified.section.tree !== tree) {
    return {
      ok: false,
      error: `verify ran on tree ${verified.section.tree.slice(0, 12)}, not the merged tree ${tree.slice(0, 12)}`,
    }
  }
  const sandbox = readSandboxRecord(root, id)
  if (!sandbox.ok) return { ok: false, error: `cannot reconstruct the merge proof: ${sandbox.error}` }
  const written = writeMergeArtifact(
    root,
    composeArtifact({
      feature: id,
      review: staged.section,
      verify: verified.section,
      merge: {
        branch,
        merged_sha: mergedSha,
        head,
        tree,
        at: new Date().toISOString(),
        checks: [
          { name: "branch-in-trunk-history", ok: true },
          { name: "branch-carries-own-commits", ok: true },
          { name: "proof-reconstructed-from-staging", ok: true },
        ],
      },
      sandbox: sandboxSection(sandbox.record),
    }),
  )
  return written.ok ? { ok: true } : { ok: false, error: written.error }
}

