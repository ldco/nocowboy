import { baseShaFor } from "../task-worktree-branch"
import { git } from "../task-worktree-git"
import { TASK_BRANCH_PREFIX } from "../id"
import { MERGED_STATUS, TERMINAL_STATUSES, normalizeStatus } from "../status"
import { markFeatureInProgress, markFeatureMerged } from "../archive"
import { verifyMergeArtifact } from "../merge-artifact"
import { writeReconciledProof, type ProofSink } from "./reconcile-proof"

export interface ReconcileState extends ProofSink {
  repair: boolean
  features: Array<{ id?: unknown; status?: unknown; review?: { merged_sha?: unknown } }>
  unrecorded: string[]
  repaired: string[]
  reverted: string[]
}

/** Move a falsely merged row back to work, unless the caller asked for a pure report. */
function revertMerge(state: ReconcileState, id: string, reason: string): void {
  if (!state.repair) {
    state.unrecorded.push(id)
    return
  }
  const result = markFeatureInProgress(state.root, id, reason)
  if (!result.ok) {
    state.warnings.push(`could not return "${id}" to in_progress: ${result.error ?? "unknown error"}`)
    return
  }
  if (result.changed) state.reverted.push(id)
}

async function isAncestorOfHead(state: ReconcileState, ref: string, step: string): Promise<boolean> {
  const proof = await git(state.ctx, state.root, ["merge-base", "--is-ancestor", ref, "HEAD"], step, { quiet: true })
  return proof.ok
}

/** A branch whose tip is in HEAD but that never contributed a commit is not merged work. */
async function ownCommitCount(state: ReconcileState, branch: string): Promise<number | undefined> {
  const base = await baseShaFor(state.ctx, state.root, branch)
  if (!base) return undefined
  const own = await git(state.ctx, state.root, ["rev-list", "--count", `${base}..${branch}`], "Счёт коммитов ветки", {
    quiet: true,
  })
  return own.ok ? Number(own.stdout.trim()) : undefined
}

/** Record the proof for a row that is already claimed merged. */
async function backfillProof(state: ReconcileState, id: string, branch: string, mergedSha: string): Promise<void> {
  const existing = verifyMergeArtifact(state.root, id, { mode: "history", mergedSha })
  if (!existing.ok) {
    const wrote = await writeReconciledProof(state, id, branch, mergedSha)
    if (wrote.ok) state.proven.push(id)
    else state.warnings.push(`could not record the merge-audit artifact for "${id}": ${wrote.error}`)
  }
}

/** A `merged` row: prove the recorded SHA, or the branch itself, is in the trunk. */
async function reconcileMergedRow(
  state: ReconcileState,
  id: string,
  branch: string,
  branchSha: string,
  feature: { review?: { merged_sha?: unknown } } | undefined,
  ownCount: number | undefined,
): Promise<void> {
  const rawSha = feature?.review?.merged_sha
  const recordedSha = typeof rawSha === "string" && rawSha.length > 0 ? rawSha : undefined
  if (recordedSha) {
    if (!(await isAncestorOfHead(state, recordedSha, "Проверка коммита слияния"))) {
      revertMerge(state, id, `recorded merge commit ${recordedSha.slice(0, 12)} is not in HEAD`)
      return
    }
    await backfillProof(state, id, branch, recordedSha)
    return
  }
  if (ownCount === undefined) return
  if (ownCount === 0) {
    revertMerge(state, id, `task branch ${branch} has no commits of its own; the merge cannot be proven`)
    return
  }
  if (!(await isAncestorOfHead(state, branch, "merge-base"))) {
    state.warnings.push(`cannot prove the merge for "${id}": branch ${branch} is not an ancestor of HEAD`)
    return
  }
  // The branch is here, carries commits and is in HEAD: its tip is the merged
  // commit. Backfill it for items merged before the SHA existed.
  const wrote = await writeReconciledProof(state, id, branch, branchSha)
  if (!wrote.ok) {
    state.warnings.push(`could not record the merge-audit artifact for "${id}": ${wrote.error}`)
    return
  }
  const recorded = markFeatureMerged(state.root, id, undefined, branchSha)
  if (recorded.changed) state.proven.push(id)
  if (!recorded.ok) state.warnings.push(`could not record the merge commit for "${id}": ${recorded.error ?? "unknown error"}`)
}

/** A non-terminal row whose branch is already in the trunk. */
async function reconcileLandedRow(
  state: ReconcileState,
  id: string,
  branch: string,
  branchSha: string,
  feature: unknown,
  ownCount: number | undefined,
): Promise<void> {
  if (!(await isAncestorOfHead(state, branch, "merge-base"))) return
  if (ownCount === 0) return
  if (ownCount === undefined) {
    state.warnings.push(`branch ${branch} is in the trunk but its base is not recorded; not repairing "${id}" (cannot prove it carried work)`)
    return
  }
  state.unrecorded.push(id)
  if (!state.repair) return
  if (!feature) {
    state.warnings.push(`branch ${branch} is merged but "${id}" is not in docs/roadmap.json; cannot record it`)
    return
  }
  const wrote = await writeReconciledProof(state, id, branch, branchSha)
  if (!wrote.ok) {
    state.warnings.push(`could not record the merge-audit artifact for "${id}": ${wrote.error}`)
    return
  }
  const marked = markFeatureMerged(state.root, id, undefined, branchSha)
  if (!marked.ok) {
    state.warnings.push(`could not move "${id}" to merged: ${marked.error ?? "unknown error"}`)
    return
  }
  state.repaired.push(id)
}

/** One task branch: prove it is merged, repair a landed-but-unrecorded row. */
export async function reconcileBranch(state: ReconcileState, branch: string, branchSha: string): Promise<void> {
  const id = branch.slice(TASK_BRANCH_PREFIX.length)
  if (!id) return
  const feature = state.features.find((item) => item.id === id)
  const status = normalizeStatus(feature?.status)
  if (status && TERMINAL_STATUSES.has(status)) return
  // `merge-base --is-ancestor` is true for a branch with no commits of its own:
  // a freshly started stage points at its base, which is already in HEAD.
  // Treating that as merged is how an interrupted run lost four unfinished
  // tickets. A merge requires at least one commit that is now in HEAD.
  const ownCount = await ownCommitCount(state, branch)
  if (status === MERGED_STATUS) {
    await reconcileMergedRow(state, id, branch, branchSha, feature, ownCount)
    return
  }
  await reconcileLandedRow(state, id, branch, branchSha, feature, ownCount)
}

