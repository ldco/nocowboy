// The review gate: mark the item in_review and rebase it onto the trunk BEFORE
// the reviewer looks at it, then record the reviewer's verdict as the artifact
// the harness merges on.

import { existsSync } from "node:fs"
import { markFeatureInReview, readFeatureStatus } from "../archive"
import { conflictsFromOutput } from "../task-worktree-merge-audit"
import { MERGED_STATUS, REVIEW_STATUS } from "../status"
import { reviewGate } from "./review-gate"
import { recordApproval } from "../worker-session"
import { baseFor, currentBranch, locateRoot } from "../task-worktree-branch"
import { failure, git, makeContext, type Ctx } from "../task-worktree-git"
import { worktreePath } from "../task-worktree-paths"
import { normalizeID, taskBranch } from "../id"
import { commitWorktree, recoverInterrupted } from "./worktree-commit"
import { commitTrunkDocs } from "./commit-docs"
import { humanBacklogGuard } from "./status"
import type { WorktreeRunOptions } from "../worktree-runner"
import type { ApproveResult, ReviewResult } from "./api-types"

export async function review(input: { root: string; id: string } & WorktreeRunOptions): Promise<ReviewResult> {
  const result = await reviewInternal(input)
  if (result.ok) {
    const item = normalizeID(input.id) ?? input.id
    input.metrics?.record({ item, phase: "worker", state: "done", status: "in_review" })
    input.metrics?.record({ item, phase: "review", state: "running", status: "in_review" })
  }
  return result
}

export async function approve(input: { root: string; id: string } & WorktreeRunOptions): Promise<ApproveResult> {
  const result = await approveInternal(input)
  if (result.ok) {
    const item = normalizeID(input.id) ?? input.id
    input.metrics?.record({ item, phase: "review", state: "done", status: "in_review" })
    input.metrics?.record({ item, phase: "approve", state: "done", status: "in_review" })
  }
  return result
}

/**
 * Move a roadmap item into in_review before the reviewer runs.
 *
 * This is the review gate: finish refuses an item that was never marked
 * in_review, so the reviewer stage is visible in the roadmap and in the TUI.
 *
 * The worktree is rebased onto the trunk RIGHT HERE, before the reviewer looks
 * at it. That is what makes `review.reviewed_tree === verify.tree === merge
 * tree` possible: the reviewer sees the content the merge will land, not an
 * older base that the trunk has since moved past. A conflict surfaces now,
 * before review, instead of at merge time.
 */
/**
 * Rebase the reviewed worktree onto the trunk's CURRENT head, so the reviewer
 * sees exactly what the merge will land. A conflict surfaces here, before the
 * review, instead of at merge time.
 */
async function rebaseForReview(
  ctx: Ctx,
  root: string,
  directory: string,
): Promise<{ ok: true; warnings: string[] } | { ok: false; error: string; warnings: string[] }> {
  const head = await git(ctx, root, ["rev-parse", "HEAD"], "HEAD trunk", { quiet: true })
  if (!head.ok) return { ok: false, error: failure(head, "failed to resolve trunk HEAD"), warnings: [] }
  const rebased = await git(ctx, directory, ["rebase", head.stdout.trim()], "Rebase перед ревью")
  if (rebased.ok) return { ok: true, warnings: [] }
  const conflicts = conflictsFromOutput(`${rebased.stdout}\n${rebased.stderr}`)
  const warnings = await recoverInterrupted(ctx, directory, true)
  const reason = rebased.timedOut
    ? failure(rebased, "rebase before review timed out")
    : rebased.cancelled
      ? "Операция отменена во время rebase перед ревью. Worktree и ветка сохранены."
      : `rebase before review failed; resolve the conflict inside ${directory}, then run review again.`
  return {
    ok: false,
    error: [reason, ...(conflicts.length ? [`conflicted files: ${conflicts.join(", ")}`] : [])].join("\n"),
    warnings,
  }
}

export async function reviewInternal(input: { root: string; id: string } & WorktreeRunOptions): Promise<ReviewResult> {
  const id = normalizeID(input.id)
  if (!id) return { ok: false, changed: false, warnings: [], error: "invalid task id: " + JSON.stringify(input.id) }
  const provisional = makeContext(input.root, input, id)
  const located = await locateRoot(provisional, input.root)
  if (!located.ok) return { ok: false, changed: false, warnings: [], error: located.error, logPath: provisional.log.path }
  const root = located.root
  const ctx = makeContext(root, input, id)
  const directory = worktreePath(root, id)
  const warnings: string[] = []

  if (existsSync(directory)) {
    const recorded = await baseFor(ctx, root, taskBranch(id))
    const branchNow = await currentBranch(ctx, root)
    const guard = await humanBacklogGuard(ctx, directory, recorded ?? branchNow)
    if (!guard.ok) return { ok: false, changed: false, warnings: [], error: guard.error, logPath: ctx.log.path }
    const work = await commitWorktree(ctx, directory, id)
    if (!work.ok) return { ok: false, changed: false, warnings: [], error: work.error, logPath: ctx.log.path }
  }

  const marked = markFeatureInReview(root, id)
  if (!marked.ok) return { ok: false, changed: false, warnings: marked.warnings, error: marked.error, logPath: ctx.log.path }
  const docs = await commitTrunkDocs(ctx, marked.changed ? `docs(roadmap): move ${id} to review` : undefined, input.roadmap)
  if (!docs.ok) return { ok: false, changed: marked.changed, warnings: [], error: docs.error, logPath: ctx.log.path }
  warnings.push(...marked.warnings, ...docs.warnings)

  if (existsSync(directory)) {
    const rebased = await rebaseForReview(ctx, root, directory)
    warnings.push(...rebased.warnings)
    if (!rebased.ok) return { ok: false, changed: marked.changed, warnings, error: rebased.error, logPath: ctx.log.path }
  }
  return { ok: true, changed: marked.changed, warnings, logPath: ctx.log.path }
}

/**
 * Record the reviewer's APPROVED verdict and hand the merge to the harness.
 *
 * `review` happens BEFORE the reviewer (so the ticket is visibly in_review).
 * `approve` is the deterministic artifact AFTER the reviewer passed: the
 * harness sees it at the next step boundary and runs `finish` itself. It
 * refuses a REJECTED/missing/stale/self-review verdict; it never trusts a
 * session merely existing.
 */
export async function approveInternal(input: { root: string; id: string } & WorktreeRunOptions): Promise<ApproveResult> {
  const id = normalizeID(input.id)
  if (!id) return { ok: false, changed: false, error: `invalid task id: ${JSON.stringify(input.id)}` }
  const provisional = makeContext(input.root, input, id)
  const located = await locateRoot(provisional, input.root)
  if (!located.ok) return { ok: false, changed: false, error: located.error, logPath: provisional.log.path }
  const root = located.root
  const ctx = makeContext(root, input, id)
  const status = readFeatureStatus(root, id)
  if (status && status !== REVIEW_STATUS && status !== MERGED_STATUS && status !== "done") {
    return {
      ok: false,
      changed: false,
      error: `"${id}" is ${status}, not in_review: spawn the reviewer, then call review before approving.`,
      logPath: ctx.log.path,
    }
  }
  if (status === MERGED_STATUS || status === "done") return { ok: true, changed: false, logPath: ctx.log.path }
  if (!existsSync(worktreePath(root, id))) {
    return {
      ok: false,
      changed: false,
      error: `no worktree for "${id}"; start and review it before approving.`,
      logPath: ctx.log.path,
    }
  }
  const gate = reviewGate(root, id)
  if (!gate.ok) return { ok: false, changed: false, error: gate.error, logPath: ctx.log.path }
  recordApproval(root, id)
  return { ok: true, changed: true, logPath: ctx.log.path }
}

/**
 * Finish a task worktree: commit its work, commit roadmap metadata in the trunk,
 * rebase onto the trunk's current HEAD, fast-forward merge, then remove the
 * worktree and branch. A conflict leaves everything in place and returns the
 * conflicted files.
 *
 * The order of the steps lives in `runFinish`; this function only binds the
 * module's helpers as the pipeline's dependencies.
 */
