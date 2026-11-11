// Where a previous process stopped — and nothing more.
//
// Resuming a run used to mean re-deriving the whole situation: read the
// roadmap, list worktrees, inspect the runner queue, and (the expensive part)
// verify the entire plan and archive to find out what had already landed. That
// is backwards. The stop state is recorded durably — roadmap statuses, the
// runner queue, the worktree directories — so resuming is a READ of those
// records, and the audit that follows is bounded by the work in flight.
//
// This module is that single read. `completion_audit`, `worktree finish` and the
// resume preflight all print the same line, so the conductor never has to
// rediscover the state by scanning anything.

import { readRoadmapMerged } from "./archive"
import * as RunnerQueue from "./runner-queue"
import { normalizeStatus } from "./status"

interface ResumeState {
  /** Roadmap rows the previous process left in progress. */
  inProgress: string[]
  /** Rows waiting for the reviewer. */
  inReview: string[]
  /** Rows merged into the trunk and not yet promoted by completion-audit. */
  merged: string[]
  /** Merges enqueued by the runner but not landed yet. */
  pendingMerges: string[]
  /** Items a live runner holds right now, with the worktree it works in. */
  claims: Array<{ item: string; runnerId: string; worktree?: string }>
  /** Live runner processes that still hold a claim. */
  liveRunners: number
  /** The one deterministic thing to do next. */
  nextStep: string
}

function sortedUnique(values: string[]): string[] {
  return [...new Set(values)].sort()
}

function statuses(root: string): { inProgress: string[]; inReview: string[]; merged: string[] } {
  const roadmap = readRoadmapMerged(root)
  const features: unknown[] = Array.isArray(roadmap.data?.features) ? (roadmap.data?.features as unknown[]) : []
  const rows = features.filter((feature): feature is { id?: unknown; status?: unknown } => !!feature && typeof feature === "object")
  const ids = (status: string) =>
    sortedUnique(
      rows
        .filter((feature) => normalizeStatus(feature.status) === status && typeof feature.id === "string")
        .map((feature) => feature.id as string),
    )
  return { inProgress: ids("in_progress"), inReview: ids("in_review"), merged: ids("merged") }
}

function nextStepOf(state: Pick<ResumeState, "claims" | "inProgress" | "inReview" | "pendingMerges" | "merged">): string {
  if (state.claims.length > 0) {
    return `resume the item(s) a live runner holds: ${state.claims.map((claim) => claim.item).join(", ")} — do not start them again`
  }
  if (state.inProgress.length > 0) {
    return `resume ${state.inProgress.join(", ")} first — finish and merge it, then the completion audit promotes it to done`
  }
  if (state.inReview.length > 0) {
    return `wait for the reviewer on ${state.inReview.join(", ")} — its APPROVED verdict merges the item`
  }
  if (state.pendingMerges.length > 0) {
    return `land the queued merge(s): ${state.pendingMerges.join(", ")}`
  }
  if (state.merged.length > 0) {
    return "run the completion audit (completion_audit action=run) — it promotes the merged items to done without sweeping the archive"
  }
  return "start the next ready batch"
}

/**
 * Read the durable stop state. Never throws: an unreadable queue or roadmap
 * degrades to an empty list, because a resume must not be refused by a record
 * that is only an aid.
 */
export function resumeState(root: string): ResumeState {
  const state = statuses(root)
  let pendingMerges: string[] = []
  let claims: ResumeState["claims"] = []
  let liveRunners = 0
  try {
    const queue = RunnerQueue.status(root)
    pendingMerges = sortedUnique(queue.merges)
    claims = queue.claims
      .filter((claim) => claim.live)
      .map((claim) => ({ item: claim.item, runnerId: claim.runnerId, ...(claim.worktree ? { worktree: claim.worktree } : {}) }))
      .sort((a, b) => a.item.localeCompare(b.item))
    liveRunners = queue.runners.filter((runner) => runner.live).length
  } catch {
    // Queue state is an aid, never a reason to fail a resume.
  }
  const nextStep = nextStepOf({ ...state, pendingMerges, claims })
  return { ...state, pendingMerges, claims, liveRunners, nextStep }
}

const NONE = "none"

function listed(values: readonly string[]): string {
  return values.length > 0 ? values.join(", ") : NONE
}

/**
 * One line, printed first by every resume/finish path: the five places a
 * previous process can stop, and the single next step.
 */
export function formatResumeState(state: ResumeState): string {
  const claims =
    state.claims.length > 0
      ? state.claims
          .map((claim) => `${claim.item} (${claim.runnerId}${claim.worktree ? ` — ${claim.worktree}` : ""})`)
          .join(", ")
      : NONE
  return [
    `resume state: pending merges: ${listed(state.pendingMerges)}`,
    `in_progress: ${listed(state.inProgress)}`,
    `in_review: ${listed(state.inReview)}`,
    `merged not done: ${listed(state.merged)}`,
    `live claims: ${claims}`,
    ...(state.liveRunners > 0 ? [`live runners: ${state.liveRunners}`] : []),
  ].join(" · ") + ` — NEXT: ${state.nextStep}`
}
