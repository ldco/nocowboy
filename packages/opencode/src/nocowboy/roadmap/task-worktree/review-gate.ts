import { existsSync } from "node:fs"
import path from "node:path"
import { readFeatureStatus } from "../archive"
import { normalizeID } from "../id"
import {
  changedPathsSince,
  readReviewSection,
  requiredDomainChecks,
  validateDomainChecks,
  validateReviewForApproval,
  worktreeTree,
  type ReviewSection,
} from "../merge-artifact"
import { MERGED_STATUS, REVIEW_STATUS } from "../status"
import { worktreePath } from "../task-worktree-paths"

/** The tree the worktree content produces, including uncommitted work. */
function cleanWorktreeTree(root: string, id: string): { ok: true; tree: string } | { ok: false; error: string } {
  return worktreeTree(worktreePath(root, id))
}


/**
 * The review gate shared by `approve` and `finish`.
 *
 * The artifact is the reviewer's structured verdict, not the existence of a
 * reviewer session: a REJECTED, missing, self-review or stale verdict must not
 * merge code. "Current" means the verdict's `reviewed_tree` equals the worktree
 * HEAD tree right now — if the worker changed anything after review, the
 * reviewer saw different code and the verdict is stale.
 */
export function reviewGate(root: string, id: string): { ok: true; review: ReviewSection } | { ok: false; error: string } {
  const staged = readReviewSection(root, id)
  if (!staged.ok) return { ok: false, error: staged.error }
  const approval = validateReviewForApproval(staged.section)
  if (!approval.ok) return { ok: false, error: approval.error }
  const current = cleanWorktreeTree(root, id)
  if (!current.ok) return { ok: false, error: current.error }
  if (staged.section.reviewed_tree !== current.tree) {
    return {
      ok: false,
      error: [
        `stale review: the reviewer covered tree ${staged.section.reviewed_tree.slice(0, 12)}, but the worktree is now at ${current.tree.slice(0, 12)}.`,
        "Re-run the reviewer on the current tree; an approval for other code must not merge.",
      ].join("\n"),
    }
  }
  // The evidence chain is re-validated against the CURRENT paths, not just the
  // paths the reviewer saw: a hand-written staging file (or a path added after
  // review) must not slip past a required domain check. The queue and finish
  // both go through this gate, so an incomplete chain never starts a merge.
  const changed = changedPathsSince(worktreePath(root, id), root)
  if (!changed.ok) return { ok: false, error: `incomplete evidence chain: ${changed.error}` }
  const required = requiredDomainChecks(changed.paths)
  const coverage = validateDomainChecks(staged.section.checks, required)
  if (!coverage.ok) {
    return {
      ok: false,
      error: [
        `incomplete evidence chain: ${coverage.error}`,
        "The approval must cover every domain check the changed paths require; re-run the reviewer on the current tree.",
      ].join("\n"),
    }
  }
  return { ok: true, review: staged.section }
}

/**
 * The reviewer's verdict for the CURRENT worktree tree, exposed for the
 * auto-merge queue.
 *
 * `finish` consumes the same gate; the queue needs it BEFORE it takes the
 * merge lock so a stale/stale-verdict item is rejected without touching the
 * trunk and without blocking the items behind it.
 */
export function currentReview(
  root: string,
  id: string,
): { ok: true; review: ReviewSection } | { ok: false; error: string } {
  const normalized = normalizeID(id)
  if (!normalized) return { ok: false, error: `invalid task id: ${JSON.stringify(id)}` }
  return reviewGate(root, normalized)
}


export function finishGate(root: string, id: string): { ok: true; review: ReviewSection } | { ok: false; error: string } {
  const roadmapPath = path.join(root, "docs", "roadmap.json")
  const currentStatus = existsSync(roadmapPath) ? readFeatureStatus(root, id) : undefined
  if (
    currentStatus &&
    currentStatus !== REVIEW_STATUS &&
    currentStatus !== MERGED_STATUS &&
    currentStatus !== "done"
  ) {
    return {
      ok: false,
      error: [
        '"' + id + '" is ' + currentStatus + ', not in_review: the ticket has not passed its own review.',
        'Spawn the reviewer with directory="<worktree>" and, once it passes, call worktree(action="review", id="<item>") before finish.',
        'The worktree and branch were kept; the trunk was not changed.',
      ].join("\n"),
    }
  }
  return reviewGate(root, id)
}

