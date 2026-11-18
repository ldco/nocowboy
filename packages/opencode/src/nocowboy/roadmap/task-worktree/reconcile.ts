// Merged-but-unrecorded detection: a crashed finish leaves the trunk carrying
// code the plan still calls `planned`. Reconciliation only ever re-derives
// facts it can prove from git and the staged reviewer/verifier artifacts; it
// never promotes anything to `done` (the audit still has to accept it).

import { locateRoot } from "../task-worktree-branch"
import { NOOP_LOG, failure, git, makeContext, type Ctx } from "../task-worktree-git"
import { TASK_BRANCH_PREFIX } from "../id"
import { reconcileBranch, type ReconcileState } from "./reconcile-rows"
import { readRoadmapMerged } from "../archive"
import { commitTrunkDocs } from "./commit-docs"
import type { WorktreeRunOptions } from "../worktree-runner"

export interface ReconcileResult {
  ok: boolean
  /** Task branches already merged into the trunk whose feature is not merged/done. */
  unrecorded: string[]
  /** Items repaired to merged during this call. */
  repaired: string[]
  /** Falsely merged items re-entered the queue as planned during this call. */
  reverted: string[]
  /** Merged items whose merge proof (commit SHA) was recorded this call. */
  proven: string[]
  warnings: string[]
  error?: string
}

function parseRefs(stdout: string): Array<{ branch: string; sha: string }> {
  const refs: Array<{ branch: string; sha: string }> = []
  for (const line of stdout.split("\n").map((row) => row.trim()).filter(Boolean)) {
    const [branch, sha] = line.split(/\s+/)
    if (branch && sha) refs.push({ branch, sha })
  }
  return refs
}

/** Reconciliation is a trunk writer: it commits the repaired roadmap metadata. */
export async function reconcileUnlocked(input: { root: string; repair?: boolean } & WorktreeRunOptions): Promise<ReconcileResult> {
  const empty: ReconcileResult = { ok: false, unrecorded: [], repaired: [], reverted: [], proven: [], warnings: [] }
  const provisional = makeContext(input.root, input, "reconcile", NOOP_LOG)
  const located = await locateRoot(provisional, input.root)
  if (!located.ok) return { ...empty, error: located.error }
  const root = located.root
  const ctx = makeContext(root, input, "reconcile", NOOP_LOG)
  const roadmap = readRoadmapMerged(root)
  if (!roadmap.data) return { ...empty, error: roadmap.error ?? "roadmap is not readable" }
  const refs = await git(
    ctx,
    root,
    ["for-each-ref", "--format=%(refname:short) %(objectname)", `refs/heads/${TASK_BRANCH_PREFIX}`],
    "Список task-веток",
    { quiet: true },
  )
  if (!refs.ok) return { ...empty, error: failure(refs, "failed to list task branches") }
  const state: ReconcileState = {
    root,
    ctx,
    repair: input.repair !== false,
    features: roadmap.data.features ?? [],
    unrecorded: [],
    repaired: [],
    reverted: [],
    proven: [],
    warnings: [],
  }
  for (const ref of parseRefs(refs.stdout)) await reconcileBranch(state, ref.branch, ref.sha)
  if (state.repaired.length > 0 || state.reverted.length > 0 || state.proven.length > 0) {
    const docs = await commitTrunkDocs(ctx, undefined, input.roadmap)
    if (!docs.ok) state.warnings.push(`could not commit reconciled roadmap status: ${docs.error}`)
    else state.warnings.push(...docs.warnings)
  }
  return {
    ok: true,
    unrecorded: state.unrecorded,
    repaired: state.repaired,
    reverted: state.reverted,
    proven: state.proven,
    warnings: state.warnings,
  }
}
