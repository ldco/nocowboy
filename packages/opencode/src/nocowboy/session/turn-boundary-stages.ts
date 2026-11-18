/**
 * Stages of the turn boundary. Each stage owns one piece of pre-step work and
 * returns text/notes instead of writing to the session: the caller decides what
 * the user sees, and a test can drive every stage through its seam.
 *
 * A stage never holds the step longer than the deadline. Work that outlives it
 * keeps running — the merge queue is durable on disk — and the result says so.
 */
import * as TaskWorktree from "@/nocowboy/roadmap/task-worktree"
import * as AutoMerge from "@/nocowboy/roadmap/auto-merge"
import * as ItemPipeline from "@/nocowboy/roadmap/item-pipeline"
import { roadmapMetadataFromConfig, roadmapPipelineFromConfig } from "@/nocowboy/roadmap/metadata"
import { semanticSettingsFromConfig } from "@/nocowboy/audit/semantic/live"

/** How long a boundary may block the step before the rest finishes in the background. */
export const DEFAULT_TURN_BOUNDARY_DEADLINE_MS = 2_000

/** Reconcile is throttled per session: a long turn with many steps heals once a minute. */
export const RECONCILE_INTERVAL_MS = 60_000

export interface TurnBoundaryNote {
  level: "info" | "warn"
  message: string
  data?: Record<string, unknown>
}

export interface TurnBoundaryResult {
  /** Text parts to append to the assistant message, in order. */
  text: string[]
  /** Diagnostics the caller logs with its own session logger. */
  notes: TurnBoundaryNote[]
  /** A hard stop: the caller finishes the message without calling the model. */
  stop?: "stale"
  /** A stage outlived the deadline and continues on its own. */
  background: boolean
}

/** The slice of project config these stages read: roadmap metadata and semantic audit. */
export type BoundaryConfig = Parameters<typeof roadmapMetadataFromConfig>[0] & Parameters<typeof semanticSettingsFromConfig>[0]

export interface TurnBoundarySeams {
  /** Test seam for the roadmap reconcile. */
  reconcile?: typeof TaskWorktree.reconcile
  /** Test seam for the merge drain. */
  drain?: (input: Parameters<typeof AutoMerge.drainPending>[0]) => Promise<unknown>
  /** Test seam for the item pipeline. */
  drive?: (input: Parameters<typeof ItemPipeline.drive>[0]) => Promise<Awaited<ReturnType<typeof ItemPipeline.drive>>>
  /** Test seam for the roadmap summary. */
  summary?: () => Promise<{ inReview: string[] }>
  /** Test seam for the durable merge queue. */
  pending?: () => string[]
  /** Test seam for the stale-build probe. */
  stale?: () => string | undefined
  /** Clock, so a test does not wait for a real throttle window. */
  now?: () => number
}

export type Settled<T> =
  | { settled: true; ok: true; value: T }
  | { settled: true; ok: false; error: string }
  | { settled: false }

/** Never rejects: a late failure is reported where the work was started, not as an unhandled rejection. */
export async function settle<T>(work: Promise<T>): Promise<Exclude<Settled<T>, { settled: false }>> {
  try {
    return { settled: true, ok: true, value: await work }
  } catch (error) {
    return { settled: true, ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function withinDeadline<T>(work: Promise<T>, ms: number): Promise<Settled<T>> {
  const tracked = settle(work)
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<Settled<T>>((resolve) => {
    timer = setTimeout(() => resolve({ settled: false }), ms)
    timer.unref?.()
  })
  try {
    return await Promise.race([tracked, deadline])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const reconcileAt = new Map<string, number>()

/** Heal a raw `git merge` or a crashed finish that left code in HEAD while the plan says in_progress. */
export async function reconcileStage(input: {
  root: string
  sessionID: string
  deadline: number
  seams: TurnBoundarySeams
}): Promise<{ notes: TurnBoundaryNote[]; background: boolean }> {
  const now = input.seams.now ?? Date.now
  const notes: TurnBoundaryNote[] = []
  const last = reconcileAt.get(input.sessionID) ?? 0
  if (now() - last < RECONCILE_INTERVAL_MS) return { notes, background: false }
  reconcileAt.set(input.sessionID, now())
  const reconcile = input.seams.reconcile ?? TaskWorktree.reconcile
  const rec = await withinDeadline(reconcile({ root: input.root, repair: true }), input.deadline)
  if (!rec.settled) {
    notes.push({ level: "warn", message: "roadmap reconcile continues in the background" })
    return { notes, background: true }
  }
  if (!rec.ok) {
    notes.push({ level: "warn", message: "roadmap reconcile failed", data: { error: rec.error } })
    return { notes, background: false }
  }
  if (rec.value.repaired.length > 0 || rec.value.reverted.length > 0 || rec.value.proven.length > 0)
    notes.push({
      level: "info",
      message: "roadmap reconciled at a step boundary",
      data: { repaired: rec.value.repaired, reverted: rec.value.reverted, proven: rec.value.proven },
    })
  return { notes, background: false }
}
