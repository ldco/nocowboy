/**
 * Finish, steps 1-2: commit the stage's own work in the worktree, then pass the
 * review gate and move the roadmap row to `in_review` before anything merges.
 *
 * A refusal after the worktree commit keeps the commit (it is the stage's work)
 * and the worktree; only the trunk is guaranteed untouched.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { markFeatureInReview } from "./archive"
import type { FinishBase, FinishDeps, FinishResult } from "./task-worktree-finish-types"

/** Commit whatever the worker left uncommitted; refused only if git fails. */
export async function commitWorkStage(
  run: FinishBase,
  deps: FinishDeps,
): Promise<{ ok: true; committed: boolean } | { ok: false; result: FinishResult }> {
  const work = await deps.commitWorktree(run.ctx, run.directory, run.id, run.input.message)
  if (!work.ok) {
    return {
      ok: false,
      result: {
        ok: false,
        error: work.error,
        logPath: run.logPath,
        cancelled: work.cancelled,
        timedOut: work.timedOut,
        worktreeKept: true,
      },
    }
  }
  if (run.input.signal?.aborted) {
    return {
      ok: false,
      result: {
        ok: false,
        error: "Операция отменена пользователем. Worktree и ветка сохранены; trunk не изменён.",
        logPath: run.logPath,
        cancelled: true,
        worktreeKept: true,
      },
    }
  }
  return { ok: true, committed: work.committed }
}

export type GateStageResult =
  | {
      ok: true
      /** Keep the pre-review roadmap text restorable on any later failure. */
      restorePreReview: () => void
      /** True when the stage moved the row itself (its message rides the docs commit). */
      movedToReview: boolean
    }
  | { ok: false; result: FinishResult; restorePreReview: () => void; movedToReview: false }

/**
 * The finish gate: the ticket must have gone through its own review first.
 * in_review is written by worktree(action="review") before the reviewer runs;
 * merged is only a retry after a crash that landed the merge.
 */
export async function gateStage(run: FinishBase, deps: FinishDeps): Promise<GateStageResult> {
  const gate = deps.finishGate(run.root, run.id)
  if (!gate.ok) {
    return {
      ok: false,
      result: { ok: false, error: gate.error, logPath: run.logPath, worktreeKept: true },
      restorePreReview: () => {},
      movedToReview: false,
    }
  }
  const preReviewOriginal = existsSync(run.roadmapPath) ? readFileSync(run.roadmapPath, "utf-8") : undefined
  let preReview = existsSync(run.roadmapPath) ? markFeatureInReview(run.root, run.id) : undefined
  if (preReview && !preReview.ok) {
    // A repository may have a roadmap that does not list this feature (tests,
    // ad-hoc worktrees). There is then nothing to record; the failure that
    // matters is an existing feature whose status cannot be written.
    if (/not in docs\/roadmap\.json/.test(preReview.error ?? "")) {
      run.warnings.push(`roadmap has no feature "${run.id}"; review status not recorded before merge`)
      preReview = undefined
    } else {
      return {
        ok: false,
        result: {
          ok: false,
          error: [
            `could not record the review status before merging: ${preReview.error ?? "unknown error"}`,
            "Refusing to merge: a merge that the roadmap cannot record is exactly how the trunk and the plan diverge.",
            "The worktree and branch were kept; fix docs/roadmap.json and run finish again.",
          ].join("\n"),
          logPath: run.logPath,
          worktreeKept: true,
        },
        restorePreReview: () => {},
        movedToReview: false,
      }
    }
  }
  // Restore the pre-review roadmap on a failure that keeps the merge out of the
  // trunk. Existing rollbacks reset the metadata commit, but `--mixed` leaves
  // the working tree at the committed (in_review) content.
  const restorePreReview = () => {
    if (!preReviewOriginal || !existsSync(run.roadmapPath)) return
    try {
      writeFileSync(run.roadmapPath, preReviewOriginal)
    } catch (error: any) {
      run.warnings.push(`could not restore docs/roadmap.json: ${error?.message ?? error}`)
    }
  }
  return { ok: true, restorePreReview, movedToReview: preReview?.changed === true }
}
