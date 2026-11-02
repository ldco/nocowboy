// Pure model for the sidebar roadmap checklist.
//
// `docs/roadmap.json` (merged with `docs/roadmap-finished.json`) is the source
// of truth: a checkpoint the server recomputes after every merge, not a stream
// of events. `session.goal` is only an overlay for what the run is doing right
// now (its current stage) — it cannot add items and it cannot resurrect a
// finished one. That precedence is what stops the sidebar from sticking on the
// goal payload it received when the run started.
//
// The UI needs three buckets from a flat feature list:
//   - active: planned/in_progress — the work still ahead;
//   - done:   done — collapsed into a "✓ done N" block;
//   - other:  blocked/abandoned/removed/cancelled — terminal for the run, but
//             not "done"; the checklist deliberately does not render them.
//
// Everything here is pure so the partitioning and overlay rules can be tested
// without mounting the TUI.

import { TERMINAL_STATUSES } from "@/nocowboy/roadmap/status"

/** Statuses that mean "still work" in the checklist. */
export const ACTIVE_STATUSES = new Set(["planned", "in_progress"])

export interface RoadmapChecklistFeature {
  id: string
  title?: string
  status?: string
}

/**
 * The live-run part of a goal. Only `stage` is consumed: `items` is the payload
 * the sidebar used to render directly, which is exactly how a completed feature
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
  /** Planned/in_progress items, in roadmap order. */
  active: RoadmapChecklistItem[]
  /** Completed items, newest-last as stored by the roadmap. */
  done: RoadmapChecklistItem[]
  /** Number of completed items — the count in the collapsed block. */
  doneCount: number
  /** Display label for the collapsed done block: "✓ done N". */
  doneLabel: string
  /** All features in the merged roadmap (history included). */
  total: number
  /** Features whose status is exactly `done`. */
  doneTotal: number
  /** `doneTotal/total`, or "" when the roadmap has no features. */
  progress: string
  /** The current stage, only when it points at an item still in the active list. */
  stage?: string
}

/**
 * Build the checklist from the merged roadmap plus the live goal overlay.
 *
 * `hidden` is the view-only "remove" set: hidden ids disappear from the view
 * but are still counted in progress, because removing a row from the sidebar
 * must not rewrite the roadmap.
 */
export function buildChecklist(
  features: ReadonlyArray<RoadmapChecklistFeature | undefined | null>,
  overlay?: RoadmapGoalOverlay,
  hidden: Iterable<string> = [],
): RoadmapChecklist {
  const hiddenIDs = new Set(hidden)
  const active: RoadmapChecklistItem[] = []
  const done: RoadmapChecklistItem[] = []
  let total = 0
  let doneTotal = 0
  const stage = overlay?.roadmap === true && overlay.stage ? overlay.stage : undefined

  for (const feature of features) {
    if (!feature || typeof feature.id !== "string" || feature.id.length === 0) continue
    total += 1
    const status = feature.status ?? "planned"

    if (status === "done") {
      doneTotal += 1
      if (!hiddenIDs.has(feature.id)) done.push({ id: feature.id, ...(feature.title ? { title: feature.title } : {}), status })
      continue
    }

    // Terminal, but not done (blocked/abandoned/removed/cancelled): not work
    // the run can pick up and not something the done block may claim.
    if (TERMINAL_STATUSES.has(status)) continue
    if (!ACTIVE_STATUSES.has(status)) continue
    if (hiddenIDs.has(feature.id)) continue

    // The goal may only say "this planned item is the one running now". It
    // never turns a done item back into active, and it never adds an item.
    const display = stage && stage === feature.id ? "in_progress" : status
    active.push({ id: feature.id, ...(feature.title ? { title: feature.title } : {}), status: display })
  }

  return {
    active,
    done,
    doneCount: done.length,
    doneLabel: `✓ done ${done.length}`,
    total,
    doneTotal,
    progress: total > 0 ? `${doneTotal}/${total}` : "",
    stage: stage && active.some((item) => item.id === stage) ? stage : undefined,
  }
}

/** Immutable "remove from current view": add an id to the hidden set once. */
export function addHidden(hidden: Iterable<string>, id: string): string[] {
  const next = new Set(hidden)
  next.add(id)
  return [...next]
}
