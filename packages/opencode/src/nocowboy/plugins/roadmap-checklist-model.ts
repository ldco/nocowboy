// Pure model for the Roadmap tab.
//
// `docs/roadmap.json` (merged with `docs/roadmap-finished.json`) is the source
// of truth: a checkpoint the server recomputes after every merge, not a stream
// of events. `session.goal` is only an overlay for what the run is doing right
// now (its current stage) — it cannot add items and it cannot resurrect a
// finished one. That precedence is what stops the view from sticking on the
// goal payload it received when the run started.
//
// The UI needs these buckets from a flat feature list:
//   - running: work an agent is on right now. Three independent signals feed it:
//              the roadmap row is `in_progress`, the goal points at it as the
//              current stage, or a task worktree for it exists on disk. The
//              last one is what makes parallel workers visible — a worker that
//              has not touched docs/roadmap.json yet is still real work;
//   - queued:  remaining pending work the run has not picked up;
//   - active:  running + queued in roadmap order (the total non-blocked work);
//   - blocked: `blocked` — still pending, but not active work. A blocker means
//              the run cannot pick it up, so the view must not present it as
//              "up next"; it gets its own section and stays visible;
//   - done:    `done` — grouped behind a collapsed "Completed N" block;
//   - gone:    `abandoned`/`removed`/`cancelled` — terminal for the run, but not
//              "done"; the checklist deliberately does not render them.
//
// Everything here is pure so the partitioning and overlay rules can be tested
// without mounting the TUI.

import { normalizeStatus, TERMINAL_STATUSES } from "@/nocowboy/roadmap/status"
import { normalizeID } from "@/nocowboy/roadmap/task-worktree"

/** Terminal statuses that are not `done` — never rendered anywhere. */
const OMITTED_STATUSES = new Set(["abandoned", "removed", "cancelled"])

export interface RoadmapChecklistFeature {
  id: string
  title?: string
  status?: string
}

/**
 * The live-run part of a goal. Only `stage` is consumed: `items` is the payload
 * the view used to render directly, which is exactly how a completed feature
 * stayed visible. Kept on the type so callers can pass the goal object as-is.
 */
export interface RoadmapGoalOverlay {
  roadmap?: boolean
  stage?: string
  items?: ReadonlyArray<{ id: string; status: string }>
}

export interface RoadmapChecklistItem {
  id: string
  title?: string
  status: string
}

export interface RoadmapChecklist {
  /**
   * Items an agent is working on right now (status `in_progress`, the goal
   * stage, or an existing task worktree), in roadmap order. More than one is
   * normal: parallel workers each own a worktree.
   */
  running: RoadmapChecklistItem[]
  /** Pending items no worker has picked up, in roadmap order. */
  queued: RoadmapChecklistItem[]
  /** `running` + `queued`, in roadmap order. The whole non-blocked work set. */
  active: RoadmapChecklistItem[]
  /** Blocked items, in roadmap order. Never mixed into `active`. */
  blocked: RoadmapChecklistItem[]
  /** Completed items that are not hidden, newest-last as stored. */
  done: RoadmapChecklistItem[]
  /** Number of completed items visible in the done block. */
  doneCount: number
  /** Total completed items, including the ones hidden from the view. */
  doneTotal: number
  /** Completed items removed from the current view by "✕ hide". */
  hiddenDone: number
  /** All features in the merged roadmap (history included). */
  total: number
  /** `doneTotal/total`, or "" when the roadmap has no features. */
  progress: string
  /** `doneTotal/total` as a rounded percentage, for the progress bar. */
  percent: number
  /** The current stage, only when it points at an item still in the active list. */
  stage?: string
}

/**
 * Build the checklist from the merged roadmap plus the live goal overlay.
 *
 * `hidden` is the view-only "remove from this view" set. It is applied to
 * completed rows only: hide is a noise reducer for the done block, never a way
 * to make pending work disappear. Hidden ids are still counted in progress,
 * because removing a row from the view must not rewrite the roadmap.
 *
 * `running` is the set of item ids that have a task worktree on disk. It is the
 * ground truth for parallel work: the roadmap row of an in-flight item often
 * stays `planned` until the merge, so without it every worker except the one
 * named by `stage` would be invisible.
 */
export function buildChecklist(
  features: ReadonlyArray<RoadmapChecklistFeature | undefined | null>,
  overlay?: RoadmapGoalOverlay,
  hidden: Iterable<string> = [],
  running: Iterable<string> = [],
): RoadmapChecklist {
  const hiddenIDs = new Set(hidden)
  // Worktree directory names are normalized ids, while roadmap ids are written
  // by humans, so compare on the same slug (`B-52` ↔ `b-52`).
  const runningIDs = new Set<string>()
  for (const id of running) {
    runningIDs.add(id)
    const normalized = normalizeID(id)
    if (normalized) runningIDs.add(normalized)
  }
  const runningItems: RoadmapChecklistItem[] = []
  const queued: RoadmapChecklistItem[] = []
  const active: RoadmapChecklistItem[] = []
  const blocked: RoadmapChecklistItem[] = []
  const done: RoadmapChecklistItem[] = []
  let total = 0
  let doneTotal = 0
  let hiddenDone = 0
  const stage = overlay?.roadmap === true && overlay.stage ? overlay.stage : undefined
  const isRunning = (id: string): boolean => {
    if (runningIDs.has(id)) return true
    const normalized = normalizeID(id)
    return normalized !== undefined && runningIDs.has(normalized)
  }

  for (const feature of features) {
    if (!feature || typeof feature.id !== "string" || feature.id.length === 0) continue
    total += 1
    const status = normalizeStatus(feature.status) ?? "planned"

    if (status === "done") {
      doneTotal += 1
      if (hiddenIDs.has(feature.id)) {
        hiddenDone += 1
        continue
      }
      done.push({ id: feature.id, ...(feature.title ? { title: feature.title } : {}), status })
      continue
    }

    // Terminal-for-the-run statuses that are not `done` (abandoned/removed/
    // cancelled, including the legacy spelling) own no bucket. Everything else
    // is work the user must be able to see.
    if (TERMINAL_STATUSES.has(status)) continue
    if (OMITTED_STATUSES.has(status)) continue

    // Blocked work is visible, but it is not active: the run cannot pick it up
    // until the blocker is cleared, so it must not sit in the queued work.
    if (status === "blocked") {
      blocked.push({ id: feature.id, ...(feature.title ? { title: feature.title } : {}), status })
      continue
    }

    // Pending work is never filtered by `hidden`: hide is a done-block control,
    // and the 249/269 regression was exactly pending items disappearing while
    // the header still counted them.
    // Three independent signals elevate an item to "running": its own roadmap
    // status, the goal's current stage, or an existing task worktree. The last
    // one is what keeps every parallel worker visible — the goal can only name
    // one stage, and the roadmap row often stays `planned` until the merge.
    // None of them can turn a done item back into active.
    const rowRunning = status === "in_progress"
    const display = rowRunning || isRunning(feature.id) || (stage !== undefined && stage === feature.id)
      ? "in_progress"
      : status
    const item = { id: feature.id, ...(feature.title ? { title: feature.title } : {}), status: display }
    active.push(item)
    if (display === "in_progress") runningItems.push(item)
    else queued.push(item)
  }

  return {
    running: runningItems,
    queued,
    active,
    blocked,
    done,
    doneCount: done.length,
    doneTotal,
    hiddenDone,
    total,
    progress: total > 0 ? `${doneTotal}/${total}` : "",
    percent: total > 0 ? Math.round((doneTotal / total) * 100) : 0,
    stage: stage && active.some((item) => item.id === stage) ? stage : undefined,
  }
}

/** Immutable "remove from current view": add an id to the hidden set once. */
export function addHidden(hidden: Iterable<string>, id: string): string[] {
  const next = new Set(hidden)
  next.add(id)
  return [...next]
}
