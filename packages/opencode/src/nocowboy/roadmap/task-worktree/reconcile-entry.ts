import { withTrunkLock } from "../trunk-lock"
import { LockTimeout } from "@/nocowboy/workspace/file-lock"
import type { WorktreeRunOptions } from "../worktree-runner"
import { reconcileUnlocked, type ReconcileResult } from "./reconcile"

/**
 * Detect merged-but-unrecorded work.
 *
 * A crash after `git merge --ff-only` and before the roadmap metadata write
 * leaves the trunk with code the plan still calls `planned`. `finish` writes
 * `merged` after the merge, but a process kill, a manual merge, or an older
 * build can still produce this state. Reconciliation is deterministic: the
 * branch is an ancestor of HEAD, the branch name identifies the feature, and a
 * feature that is not merged/done is repaired to merged (never `done` — the
 * audit still has to accept it).
 */
export async function reconcile(input: { root: string; repair?: boolean } & WorktreeRunOptions): Promise<ReconcileResult> {
  try {
    // Reconciliation commits roadmap metadata to the trunk, so it is a trunk
    // writer like finish. It must not queue behind a long audit forever: status
    // stays useful and reports the skipped repair instead.
    return await withTrunkLock(input.root, () => reconcileUnlocked(input), { timeoutMs: 5_000 })
  } catch (error) {
    if (error instanceof LockTimeout) {
      return {
        ok: false,
        unrecorded: [],
        repaired: [],
        reverted: [],
        proven: [],
        warnings: [`reconcile skipped: the trunk writer is busy (${error.message})`],
      }
    }
    throw error
  }
}
