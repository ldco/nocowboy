/**
 * Roadmap ↔ NUTAUSIK task drift.
 *
 * Two boards describe one roadmap item: the roadmap says whether the work
 * exists, the NUTAUSIK task records execution. When they disagree, the
 * disagreement is a contract defect:
 *
 *   - an `in_progress` roadmap item with no live task (nobody is executing it);
 *   - a task marked `done` without the roadmap ever recording a merge (the
 *     second, illegitimate "done");
 *   - two tasks linked to one feature (the second board that caused the
 *     2026-11-06 incident).
 *
 * A feature archived in `docs/roadmap-finished.json` with status `done` is
 * settled history: its task's `done` agrees with the roadmap, so the pair is
 * not drift. Without the archive every archived item left a permanent finding
 * (2026-11-14: 26 of them in this repository, whose active plan is empty).
 *
 * A verification failure is not drift, it is the roadmap's own work queue: the
 * audit returns the item to `in_progress` while the task keeps the `done` of
 * the attempt that failed (nothing restarts it automatically — QG-0 would
 * demand goals nobody wrote). `feature.reopenedAt` carries that record, and
 * only a completion *after* it counts as a new done board. Without this, every
 * failed audit flagged its own returned items and blocked the next audit from
 * ever passing.
 *
 * The task facts come from the same SQLite database NUTAUSIK writes. A project
 * without `.nutausik/` simply has no tasks to drift from.
 */

import { existsSync } from "node:fs"
import { join } from "node:path"
import type { ArchivedRoadmapFeature, TrackedRoadmapFeature } from "./roadmap"

export interface TaskLinkFact {
  slug: string
  featureId: string | null
  kind: string
  status: string
  /** ISO completion moment for a terminal task; null when it was never stamped. */
  completedAt: string | null
}

interface TaskLinkFacts {
  tasks: TaskLinkFact[]
  /** The DB exists but could not be read (old schema, corrupt file). */
  error?: string
}

type TaskDriftKind = "roadmap-without-task" | "task-done-without-merge" | "duplicate-tasks"

interface TaskDriftFact {
  kind: TaskDriftKind
  target: string
  message: string
  path: string
  line: number
  evidence: string[]
}

/** Statuses that mean someone is executing the linked task. */
const LIVE_TASK_STATUSES: ReadonlySet<string> = new Set(["planning", "active", "blocked", "review"])

/**
 * True when this task completion happened after the roadmap recorded the item
 * as reopened. Only that proves a second "done" board: a completion at or
 * before the reopen is the attempt the verifier rejected, which the roadmap
 * itself already carries as history. A missing or unparseable timestamp cannot
 * prove a second completion, so it is treated as history (a false positive
 * costs more trust than a missed pattern, and `taskDone` always stamps it).
 */
function completedAfterReopen(task: TaskLinkFact, reopenedAt: string | null): boolean {
  if (!reopenedAt || !task.completedAt) return false
  const completed = Date.parse(task.completedAt)
  const reopened = Date.parse(reopenedAt)
  if (Number.isNaN(completed) || Number.isNaN(reopened)) return false
  return completed > reopened
}

/** Roadmap statuses that prove a merge happened. */
const MERGED_STATUSES: ReadonlySet<string> = new Set(["merged", "done"])

interface TaskRow {
  slug: string
  feature_id: string | null
  kind: string
  status: string
  completed_at: string | null
}

/** Read linked tasks from `<root>/.nutausik/nutausik.db` (read-only). */
export function loadTaskLinkFacts(root: string): TaskLinkFacts {
  const dbPath = join(root, ".nutausik", "nutausik.db")
  if (!existsSync(dbPath)) return { tasks: [] }
  try {
    const { Database } = require("bun:sqlite") as typeof import("bun:sqlite")
    const db = new Database(dbPath, { readonly: true })
    try {
      const rows = db
        .query(
          "SELECT slug, feature_id, kind, status, completed_at FROM tasks WHERE archived_at IS NULL ORDER BY created_at ASC, id ASC",
        )
        .all() as TaskRow[]
      return {
        tasks: rows.map((row) => ({
          slug: row.slug,
          featureId: row.feature_id,
          kind: row.kind,
          status: row.status,
          completedAt: row.completed_at,
        })),
      }
    } finally {
      db.close()
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // A database written before the link schema is the normal pre-adoption
    // state, not a defect: it has no task links to drift from.
    if (/no such column: (feature_id|kind)/i.test(message)) return { tasks: [] }
    return { tasks: [], error: `cannot read ${dbPath}: ${message}` }
  }
}

/**
 * Pure drift computation: the roadmap's active features and NUTAUSIK's linked
 * tasks in, deterministic findings out. Fixtures and tests drive this directly.
 */
export function detectTaskDrift(
  features: TrackedRoadmapFeature[],
  tasks: TaskLinkFact[],
  archived: readonly ArchivedRoadmapFeature[] = [],
): TaskDriftFact[] {
  const findings: TaskDriftFact[] = []
  // Drift is only meaningful once a project actually uses task linking. Before
  // adoption (every task internal, no feature_id) an in-progress roadmap item
  // has no linked task by definition, and reporting it would flag every repo
  // that has not opted in yet — a false positive, not a contract defect.
  const adopted = tasks.some((task) => task.featureId !== null)
  if (!adopted) return findings
  const byFeature = new Map<string, TaskLinkFact[]>()
  for (const task of tasks) {
    if (!task.featureId) continue
    const list = byFeature.get(task.featureId) ?? []
    list.push(task)
    byFeature.set(task.featureId, list)
  }

  const featureById = new Map(features.map((feature) => [feature.id, feature]))
  const archivedById = new Map(archived.map((feature) => [feature.id, feature]))

  // 1. in_progress with no live task.
  for (const feature of features) {
    if (feature.status !== "in_progress") continue
    // A verification failure returns the item to the work queue: `in_progress`
    // then means "not done", not "someone is executing it". The terminal task,
    // if any, is the attempt that failed — the audit cannot restart it (QG-0
    // requires goals nobody wrote for it), and a queued item is not a claim of
    // execution. Reporting it here deadlocks every later audit.
    if (feature.reopenedAt) continue
    const linked = byFeature.get(feature.id) ?? []
    if (linked.some((task) => LIVE_TASK_STATUSES.has(task.status))) continue
    findings.push({
      kind: "roadmap-without-task",
      target: feature.id,
      message: `roadmap item \`${feature.id}\` is in_progress with no live NUTAUSIK task`,
      path: feature.path,
      line: feature.line,
      evidence: [
        `roadmap status: in_progress`,
        linked.length === 0
          ? "no task carries this feature_id"
          : `linked tasks are terminal: ${linked.map((task) => `${task.slug}(${task.status})`).join(", ")}`,
      ],
    })
  }

  // 2. task done without a merge.
  for (const task of tasks) {
    if (!task.featureId) continue
    if (task.status !== "done" && task.status !== "done_with_concerns") continue
    const feature = featureById.get(task.featureId)
    if (feature && MERGED_STATUSES.has(feature.status)) continue
    // Archived as done: the task's `done` and the roadmap agree. Only `done`
    // settles it — a task marked done for an abandoned or removed item is
    // still a second board claiming work the roadmap does not have.
    if (!feature && archivedById.get(task.featureId)?.status === "done") continue
    // The roadmap already rejected this completion: it is the previous attempt,
    // not a second done board. Only a completion newer than the reopen is a new
    // done that never reached a merge.
    if (feature?.reopenedAt && !completedAfterReopen(task, feature.reopenedAt)) continue
    findings.push({
      kind: "task-done-without-merge",
      target: `${task.slug}:${task.featureId}`,
      message: `task \`${task.slug}\` is ${task.status}, but roadmap item \`${task.featureId}\` is not merged`,
      path: feature?.path ?? "docs/roadmap.json",
      line: feature?.line ?? 1,
      evidence: [
        `task status: ${task.status}`,
        feature ? `roadmap status: ${feature.status}` : "roadmap has no such feature",
        "only a merge plus completion-audit may mark the roadmap item done",
      ],
    })
  }

  // 3. two tasks on one feature.
  for (const [featureId, linked] of byFeature) {
    if (linked.length < 2) continue
    const feature = featureById.get(featureId)
    findings.push({
      kind: "duplicate-tasks",
      target: featureId,
      message: `${linked.length} NUTAUSIK tasks share roadmap item \`${featureId}\`: one item must have exactly one task`,
      path: feature?.path ?? "docs/roadmap.json",
      line: feature?.line ?? 1,
      evidence: linked.map((task) => `${task.slug} (${task.kind}, ${task.status})`),
    })
  }

  return findings
}
