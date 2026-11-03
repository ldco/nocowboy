// Pure model for the Roadmap tab.
//
// `docs/roadmap.json` (merged with `docs/roadmap-finished.json`) is the source
// of truth: a checkpoint the server recomputes after every merge, not a stream
// of events. `session.goal` is only an overlay for what the run is doing right
// now (its current stage) — it cannot add items and it cannot resurrect a
// finished one. That precedence is what stops the view from sticking on the
// goal payload it received when the run started.
//
// The UI needs four buckets from a flat feature list:
//   - active:  work still ahead — `planned`, `in_progress`, `pending`, and any
//              unknown status. Unknown statuses are visible on purpose: the
//              249/269 regression came from silently dropping non-terminal
//              features;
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
  /** Pending/running items, in roadmap order. */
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
 */
export function buildChecklist(
  features: ReadonlyArray<RoadmapChecklistFeature | undefined | null>,
  overlay?: RoadmapGoalOverlay,
  hidden: Iterable<string> = [],
): RoadmapChecklist {
  const hiddenIDs = new Set(hidden)
  const active: RoadmapChecklistItem[] = []
  const blocked: RoadmapChecklistItem[] = []
  const done: RoadmapChecklistItem[] = []
  let total = 0
  let doneTotal = 0
  let hiddenDone = 0
  const stage = overlay?.roadmap === true && overlay.stage ? overlay.stage : undefined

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
    // until the blocker is cleared, so it must not sit in "Up next".
    if (status === "blocked") {
      blocked.push({ id: feature.id, ...(feature.title ? { title: feature.title } : {}), status })
      continue
    }

    // Pending work is never filtered by `hidden`: hide is a done-block control,
    // and the 249/269 regression was exactly pending items disappearing while
    // the header still counted them.
    // The goal may only say "this item is the one running now". It never turns
    // a done item back into active and it never adds an item.
    const display = stage && stage === feature.id ? "in_progress" : status
    active.push({ id: feature.id, ...(feature.title ? { title: feature.title } : {}), status: display })
  }

  return {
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
