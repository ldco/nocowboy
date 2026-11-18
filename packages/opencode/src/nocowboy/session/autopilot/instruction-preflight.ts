import type { ExhaustedTask } from "@/nocowboy/roadmap/worker-session"
import type { TaskWorktreeInfo } from "@/nocowboy/roadmap/task-worktree"
import { holdsWork, preflightNextStep, preflightResumeLines, preflightStateLines, type PreflightQueue } from "../preflight-state"
import { type PreflightStages } from "../preflight-stages"
import type { OpenEscalation } from "./escalations"
import { escalationInstruction } from "./escalations"
import { batchWidth } from "./width"

/**
 * The scope wall: a roadmap run implements the roadmap, never the backlog.
 * The backlog is a triage parking lot — importing or implementing an idea
 * from it during a run changes the scope the human armed and can never
 * terminate (the run would keep finding new "planned" work). Promotion is a
 * separate, human-owned action that writes docs/roadmap.json first.
 */
export function scopeInstruction(): string {
  return [
    "SCOPE: only features that are in docs/roadmap.json (status planned/in_progress) belong to this run.",
    "docs/backlog/** is a triage parking lot, NOT the roadmap: never import, promote, plan or implement a backlog item here,",
    "and never count backlog items as remaining work — they become runnable only after a human promotes them into docs/roadmap.json.",
    "Work inside docs/roadmap.json is `planned`; the old `backlog` status is legacy and is read as `planned`.",
  ].join("\n")
}

/**
 * The deterministic state block delivered on the first turn of a run and on
 * every resume: roadmap health, the exact items in flight, and what each open
 * worktree already contains. The conductor must never have to rediscover
 * this, and unfinished work must be named before any merge/audit step.
 */
/** A stuck review is a blocker, not a free slot: name it before anything else. */
function stuckReviewLines(stuckReviews: readonly ExhaustedTask[]): string[] {
  if (stuckReviews.length === 0) return []
  const lines = ["", "BLOCKED — subagent retry budget exhausted (fix this before any new item):"]
  for (const stuck of stuckReviews) {
    lines.push(
      `- ${stuck.item}: ${stuck.agent} interrupted ${stuck.attempts}/${stuck.max} times — resume that ${stuck.agent} with the recorded finding, or mark the item blocked with it`,
    )
  }
  return lines
}

/** Where the run may work: the current item, or the queue a conductor resumes. */
function scopeLines(
  input: { inProgress: string[]; inReview: string[]; insideWorktree?: boolean; stages?: PreflightStages },
  context: { inFlight: string[]; queued: string[]; width: number },
): string[] {
  if (input.insideWorktree) {
    return ["", "This session runs inside a task worktree. Finish only this item; do not touch the trunk roadmap."]
  }
  return preflightResumeLines({
    inFlight: context.inFlight,
    queued: context.queued,
    inReview: input.inReview,
    width: context.width,
    ...(input.stages ? { stages: input.stages } : {}),
  })
}

export function preflightInstruction(input: {
  /** `formatRoadmapHealth` output. */
  health: string
  inProgress: string[]
  inReview: string[]
  merged: string[]
  worktrees: TaskWorktreeInfo[]
  /** The session already runs inside an item worktree. */
  insideWorktree?: boolean
  /**
   * Durable runner-queue state (live claims, items waiting to merge). The
   * roadmap statuses alone cannot show an item a runner holds or one whose
   * merge is queued but not yet landed.
   */
  queue?: PreflightQueue
  /**
   * Open escalations (ADR-015). Delivered first: a recorded blocker outranks
   * roadmap discovery, and the agent must resolve it with evidence instead of
   * silently starting the next item.
   */
  escalations?: readonly OpenEscalation[]
  project?: string
  /**
   * Items whose subagent retry budget is spent (harness-computed from the
   * durable records). Such an item cannot reach a verdict or a merge until
   * that agent is resumed by hand, so no new roadmap item may start beside
   * it — a stuck review is a blocker, not a free slot.
   */
  stuckReviews?: readonly ExhaustedTask[]
  /**
   * Width of the run's slot pool. A parallel run (`> 1`) may keep claimed
   * items moving beside the resumed work, so the preflight must not forbid
   * filling its free slots. Defaults to a sequential run.
   */
  parallel?: number
  /** Durable per-item stage: an approved-but-unmerged item needs its worker. */
  stages?: PreflightStages
}): string {
  const escalationBlock = escalationInstruction(input.escalations ?? [], input.project)
  const lines = ["<roadmap-preflight>", ...(escalationBlock ? [escalationBlock, ""] : []), input.health]
  const stuckReviews = input.stuckReviews ?? []
  const width = batchWidth(input.parallel)
  const started = input.worktrees.filter(holdsWork)
  const prepared = input.worktrees.filter((item) => !holdsWork(item))
  // An in_review item is unfinished work: its reviewer has not produced a
  // verdict yet, so the run must finish that review (or unblock it) before it
  // starts anything else. Leaving it out is how a ticket with a dead reviewer
  // was invisible and the run took the next planned item instead.
  const inFlight = [...new Set([...input.inProgress, ...input.inReview, ...started.map((item) => item.id)])]
  // An in_progress row can have an empty worktree (a worker died after the row
  // moved to in_progress, before its first file). It is already in flight, so it
  // must not also be queued for a fresh worker: "continue X" and "dispatch a
  // worker now for X" would contradict each other.
  const queued = prepared.map((item) => item.id).filter((id) => !inFlight.includes(id))
  lines.push("", "Where the previous process stopped:", ...preflightStateLines(input))

  lines.push(...stuckReviewLines(stuckReviews))
  lines.push(...scopeLines(input, { inFlight, queued, width }))
  if (input.merged.length > 0) {
    lines.push(
      `Merged items await completion-audit (${input.merged.join(", ")}); the audit runs only after the in-flight items above are finished.`,
    )
  }
  lines.push(
    "",
    preflightNextStep({
      insideWorktree: input.insideWorktree ?? false,
      stuck: [...new Set(stuckReviews.map((stuck) => stuck.item))],
      inFlight,
      queued,
      merged: input.merged,
      width,
      inReview: input.inReview,
      ...(input.stages ? { stages: input.stages } : {}),
    }),
  )
  lines.push("</roadmap-preflight>")
  return lines.join("\n")
}
