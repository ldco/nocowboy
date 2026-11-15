/**
 * State lines for the roadmap preflight.
 *
 * The preflight is a read of durable state, and the words that describe that
 * state are decided here, away from the instruction template: what a worktree
 * contains, which items are in flight, and the one next step. A claimed
 * worktree with no commit and no uncommitted file is the case this module
 * exists for — it looks like work in flight but must be started, which is how
 * a parallel run ended up holding four slots with no workers (PM4, 2026-11-15).
 */

import type { TaskWorktreeInfo } from "../roadmap/task-worktree"
import { splitInReview, stageSuffix, type PreflightStages } from "./preflight-stages"

/** Durable runner-queue state the preflight prints beside the roadmap statuses. */
export interface PreflightQueue {
  pendingMerges: string[]
  claims: Array<{ item: string; runnerId: string; worktree?: string }>
  liveRunners: number
}

/** A worktree that holds real progress: commits or uncommitted files. */
export function holdsWork(item: TaskWorktreeInfo): boolean {
  return (item.commits ?? 0) > 0 || (item.dirty?.length ?? 0) > 0
}

export function preflightWorktreeLines(worktrees: readonly TaskWorktreeInfo[]): string[] {
  if (worktrees.length === 0) return ["- open task worktrees: none"]
  const lines = ["- open task worktrees:"]
  for (const item of worktrees) {
    const dirty = item.dirty?.length ?? 0
    const commits = item.commits ?? 0
    // A claimed worktree with nothing in it was never started: the previous
    // process died before dispatching the worker. Say so instead of implying
    // progress that does not exist.
    const mark = holdsWork(item) ? "" : " — no work yet; dispatch a worker"
    lines.push(
      `  - ${item.id}: ${dirty} uncommitted file(s), ${commits} commit(s) on ${item.branch} — ${item.directory}${mark}`,
    )
  }
  return lines
}

export function preflightStateLines(input: {
  inProgress: string[]
  inReview: string[]
  merged: string[]
  worktrees: TaskWorktreeInfo[]
  queue?: PreflightQueue
  /** Durable per-item stage (see preflight-stages): who works on it now. */
  stages?: PreflightStages
}): string[] {
  const lines: string[] = []
  if (input.inProgress.length > 0) lines.push(`- in_progress in docs/roadmap.json: ${input.inProgress.join(", ")}`)
  lines.push(...preflightWorktreeLines(input.worktrees))
  if (input.inReview.length > 0) {
    // `in_review` covers a pending verdict AND an approved item whose merge the
    // verifier refused. The durable stage decides which line the item belongs to.
    const { reviewing, needsWorker } = splitInReview(input.inReview, input.stages)
    const annotated = (ids: string[]) => ids.map((id) => `${id}${stageSuffix(input.stages?.[id])}`).join(", ")
    if (reviewing.length > 0) lines.push(`- with the reviewer (in_review): ${annotated(reviewing)}`)
    if (needsWorker.length > 0) lines.push(`- approved but not merged (in_review): ${annotated(needsWorker)}`)
  }
  if (input.merged.length > 0) lines.push(`- merged, awaiting completion-audit: ${input.merged.join(", ")}`)
  if (!input.queue) return lines
  if (input.queue.claims.length > 0) {
    lines.push(
      `- claimed by a live runner (do NOT start these again): ${input.queue.claims
        .map((claim) => `${claim.item} (${claim.runnerId}${claim.worktree ? ` — ${claim.worktree}` : ""})`)
        .join(", ")}`,
    )
  }
  if (input.queue.pendingMerges.length > 0) {
    lines.push(`- merge queued, not landed yet: ${input.queue.pendingMerges.join(", ")}`)
  }
  if (input.queue.liveRunners > 0) lines.push(`- live runner processes: ${input.queue.liveRunners}`)
  return lines
}

/**
 * What to do with the items in flight. A sequential run finishes them first;
 * a parallel run resumes them AND fills its free slots, because a slot the
 * harness already claimed but never staffed is not "work in flight" — it is
 * work that must start now.
 */
export function preflightResumeLines(input: {
  inFlight: readonly string[]
  queued: readonly string[]
  inReview: readonly string[]
  width: number
  /** Durable per-item stage (see preflight-stages): who works on it now. */
  stages?: PreflightStages
}): string[] {
  if (input.inFlight.length === 0) {
    if (input.queued.length === 0) {
      return ["", "Nothing is in progress and no task worktree is open. Start the next ready batch."]
    }
    return [
      "",
      `PREPARED, NOT STARTED: ${input.queued.join(", ")} — the harness claimed their slots but no worker ran. Dispatch a worker for each now${
        input.width > 1
          ? ` in ONE assistant message, and fill the remaining free slots up to ${input.width} with ready items`
          : ""
      }.`,
    ]
  }
  const resumed = input.inFlight.join(", ")
  const lines = [
    "",
    input.width > 1
      ? `RESUME FIRST: continue ${resumed} from the state above${
          input.queued.length > 0
            ? `, and dispatch a worker now for ${input.queued.join(", ")} — their slots are claimed and no worker ever ran`
            : ""
        }.`
      : `RESUME FIRST: continue ${resumed} from the state above. Do not start a planned item while this work is open.`,
    "Inspect each open worktree (`git status --short`, `git log --oneline -5`) and continue from its uncommitted files and commits; never reset or discard them.",
    input.width > 1
      ? `A parallel run keeps up to ${input.width} independent items in flight: never launch a second worker for an item that already has one, and fill every free slot with the items this preflight names. Finish the in-flight items (reviewer → worktree review → worktree finish), then run completion_audit — do NOT start a merge or an audit of another item first.`
      : "A merge/audit comes after the in-flight work: finish these items (reviewer → worktree review → worktree finish), then run completion_audit. Do NOT run completion-audit or merge another item first.",
  ]
  const { reviewing, needsWorker } = splitInReview(input.inReview, input.stages)
  if (needsWorker.length > 0) {
    // An approved item the verifier refused is not waiting for a reviewer: the
    // code itself must change, so a new review would only approve the same
    // broken stack again (the loop PM4 `ui-02` sat in for four hours).
    const tasks = needsWorker
      .map((id) => (input.stages?.[id]?.taskID ? `${id} (task_id ${input.stages[id].taskID})` : id))
      .join(", ")
    lines.push(
      `ITS WORKER MUST FIX: ${tasks} — the stack verifier refused the merge after an APPROVED review, so nothing was merged. Resume the SAME worker with this finding, then mark the item in review and run its reviewer again:`,
      ...needsWorker.flatMap((id) => {
        const finding = input.stages?.[id]?.finding
        return finding ? [`  - ${id}: ${finding}`] : []
      }),
    )
  }
  if (reviewing.length === 0) return lines
  const verb = reviewing.length === 1 ? "is" : "are"
  lines.push(
    input.width > 1
      ? `REVIEW GATE: ${reviewing.join(", ")} ${verb} with the reviewer — resume that reviewer and record the verdict; the other slots keep running.`
      : `REVIEW GATE: ${reviewing.join(", ")} ${verb} with the reviewer — resume that reviewer, record the verdict and merge the item before starting new work.`,
  )
  return lines
}

/** One deterministic next step, computed from the same facts as the state block. */
export function preflightNextStep(input: {
  insideWorktree: boolean
  stuck: readonly string[]
  inFlight: readonly string[]
  queued: readonly string[]
  merged: readonly string[]
  width: number
  inReview?: readonly string[]
  /** Durable per-item stage (see preflight-stages): who works on it now. */
  stages?: PreflightStages
}): string {
  if (input.insideWorktree) {
    return "NEXT STEP: finish this item in its worktree (reviewer → worktree review → worktree finish); do not touch the trunk roadmap."
  }
  if (input.stuck.length > 0) {
    return `NEXT STEP: unblock ${input.stuck.join(", ")} first — resume the recorded agent with the finding or mark the item blocked; no new item may start while it is stuck.`
  }
  const needsWorker = splitInReview(input.inReview ?? [], input.stages).needsWorker
  if (needsWorker.length > 0) {
    return `NEXT STEP: resume the worker of ${needsWorker.join(", ")} with the verifier finding first — the item is approved but not merged, and another review cannot fix it.`
  }
  if (input.inFlight.length > 0) {
    const more = input.queued.length > 0 ? `, and dispatch a worker now for ${input.queued.join(", ")}` : ""
    return input.width > 1
      ? `NEXT STEP: resume ${input.inFlight.join(", ")} first${more} — keep the pool at ${input.width}; the completion audit promotes merged work to done when it drains.`
      : `NEXT STEP: resume ${input.inFlight.join(", ")} first — finish their review and merge them, then the completion audit promotes merged work to done.`
  }
  if (input.queued.length > 0) {
    return `NEXT STEP: dispatch a worker for ${input.queued.join(", ")} now — the slots are already claimed, no new claim is needed.`
  }
  if (input.merged.length > 0) {
    return "NEXT STEP: run the completion audit (completion_audit action=run) — it promotes the merged items to done without sweeping the archive."
  }
  return "NEXT STEP: start the next ready batch."
}
