// Pure model for the Roadmap tab.
//
// `docs/roadmap.json` (merged with `docs/roadmap-finished.json`) is the source
// of truth: a checkpoint the server recomputes after every merge, not a stream
// of events. `session.goal` is only an overlay for what the run is doing right
// now (its current stage) — it cannot add items and it cannot resurrect a
// finished one.
//
// THE ACCOUNTING INVARIANT
//
// Roadmap data has six mutually exclusive work states, and the view keeps all
// six rather than lying about one of them:
//   - done        — completed and not removed from this view by "hide";
//   - in_review   — the ticket is with the reviewer. NOT complete and NOT
//                   merged: it must not count toward the progress bar;
//   - merged      — the code is in the trunk, the whole-roadmap audit has not
//                   passed. NOT complete until completion-audit promotes it to `done`;
//   - in_progress — an agent is on it right now. Three independent signals:
//                   the roadmap row is `in_progress`, the goal points at it as
//                   the current stage, or a task worktree for it exists on
//                   disk. The last one is what makes parallel workers visible;
//   - queued      — work the run can pick up next, in roadmap order;
//   - blocked     — pending work that the run cannot pick up until a blocker
//                   clears. It is NOT queued: "queued" means it will be worked
//                   on, and a blocked item will not. It is also not done.
//
// `total` is the size of that plan, and this invariant must always hold:
//
//     total === doneTotal + review.length + merged.length + running.length + queued.length + blocked.length
//
// Archived history is outside the plan but inside the file, so:
//
//     source === total + excluded + invalid.length
//
// `balanced` reports both. The tab renders a loud warning when it is false,
// instead of silently printing counts that do not add up.
//
// Two kinds of entries are NOT part of the plan and therefore not in `total`,
// but they are never dropped from the view either:
//   - `excluded`: terminal non-done statuses (`abandoned`/`removed`/`cancelled`).
//     They stay in the merged archive for history. They are returned as
//     `archived` and rendered in their own fold section, and they DO count in
//     the progress bar: a full green bar over abandoned tickets is a false
//     "everything is done". Counting them in `total` was the other bug (the
//     header counted them while the list could not show them).
//   - `invalid`: entries with no usable id, or a duplicate id. They cannot be
//     opened or marked done, so they are surfaced in their own warning section,
//     never silently dropped.
//
// Everything here is pure so the accounting can be tested without mounting the
// TUI.

import { isKnownStatus, normalizeStatus } from "@/nocowboy/roadmap/status"
import { normalizeID } from "@/nocowboy/roadmap/task-worktree"

/** Terminal statuses that are not `done` — archived history, not plan work. */
const EXCLUDED_STATUSES = new Set(["abandoned", "removed", "cancelled"])

/** The work states every roadmap feature belongs to. */
export type RoadmapPhase = "done" | "in_review" | "merged" | "in_progress" | "queued" | "blocked" | "archived"

/**
 * The durable review trail written by the roadmap archive. The sidebar only
 * needs the verdict and the failure tail to explain why an item is still in
 * review; it does not re-implement the audit.
 */
export interface RoadmapReviewTrail {
  started_at?: string
  failed_at?: string
  completed_at?: string
  audit?: { ok?: boolean; at?: string; error?: string }
}

export interface RoadmapChecklistFeature {
  id: string
  title?: string
  status?: string
  /** Release the feature belongs to (`v1.29.0`). Displayed, never used for status. */
  version?: string
  review?: RoadmapReviewTrail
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
  /** Release tag, when the source row carries one: the only thing that tells a
   * retagged item apart from leftover work of a closed release. */
  version?: string
  /** Exactly one work state; never a raw roadmap status. */
  status: RoadmapPhase
  /** A source entry that could not join the plan (bad or duplicate id). */
  unknown?: boolean
  /**
   * The raw status was not one the schema accepts. The entry is corrupt data:
   * the run ignores it (like `blocked`), so it is not queued and cannot be
   * started, but it stays visible in the Unknown section. `"(missing)"` means
   * no status at all.
   */
  statusUnknown?: string
  /** Review trail, when this item has ever entered `in_review`. */
  review?: RoadmapReviewTrail
}

export interface RoadmapChecklist {
  /** Tickets with the reviewer: their own review has not passed yet. */
  review: RoadmapChecklistItem[]
  /** Tickets merged into the trunk and waiting for completion-audit. */
  merged: RoadmapChecklistItem[]
  /** Items an agent is working on right now, in roadmap order. */
  running: RoadmapChecklistItem[]
  /** Pending items the run can pick up, in roadmap order. Never blocked rows. */
  queued: RoadmapChecklistItem[]
  /** `running` + `queued`, in roadmap order. Work the run can act on. */
  active: RoadmapChecklistItem[]
  /** Pending items parked behind a blocker, in roadmap order. Counted in `total`. */
  blocked: RoadmapChecklistItem[]
  /** Completed items that are not hidden, newest-last as stored. */
  done: RoadmapChecklistItem[]
  /** Number of completed items visible in the done block. */
  doneCount: number
  /** Total completed items, including the ones hidden from the view. */
  doneTotal: number
  /** Completed items removed from the current view by "✕ hide". */
  hiddenDone: number
  /** Every entry the merged source yielded: `total + excluded + invalid.length`. */
  source: number
  /** Features in the plan: done + review + running + queued + blocked. */
  total: number
  /** Terminal non-done features left out of the plan (history). */
  excluded: number
  /**
   * The archived (abandoned/removed/cancelled) rows, in roadmap order, so the
   * view can render them as a fold section instead of a bare count line.
   * `archived.length === excluded`.
   */
  archived: RoadmapChecklistItem[]
  /** Source entries that cannot join the plan (bad id or duplicate id). */
  invalid: RoadmapChecklistItem[]
  /**
   * Both accounting identities hold:
   *   total === doneTotal + review.length + merged.length + running.length + queued.length + blocked.length
   *   source === total + excluded + invalid.length
   */
  balanced: boolean
  /**
   * `doneTotal/(total + excluded)`, or "" when the file has no real tickets.
   * Archived non-done tickets stay in the denominator: completion of the file
   * is what the bar claims, and hiding abandoned work behind a 100% bar is a
   * false positive. In-review work is not progress either.
   */
  progress: string
  /** `doneTotal/(total + excluded)` as a rounded percentage, for the bar. */
  percent: number
  /** The current stage, only when it points at a running item. */
  stage?: string
}

/**
 * Releases a list of rows belongs to, for the section header.
 *
 * A queued section without its release tag is indistinguishable from leftover
 * work of a closed release. One or two releases are named in full; more are
 * abbreviated (`v1.29.0, v1.30.0 +1`) so the fixed 42-cell sidebar cannot lose
 * the count to a growing tag list. Rows without a version are ignored; an empty
 * list yields `undefined` so the header omits the note instead of printing "".
 */
export function queueReleaseNote(items: ReadonlyArray<{ version?: string }>): string | undefined {
  const versions: string[] = []
  for (const entry of items) {
    const version = entry.version?.trim()
    if (!version || versions.includes(version)) continue
    versions.push(version)
  }
  if (versions.length === 0) return undefined
  if (versions.length <= 2) return versions.join(", ")
  return `${versions[0]}, ${versions[1]} +${versions.length - 2}`
}

function item(feature: RoadmapChecklistFeature, status: RoadmapPhase): RoadmapChecklistItem {
  return {
    id: feature.id,
    ...(feature.title ? { title: feature.title } : {}),
    ...(feature.version ? { version: feature.version } : {}),
    ...(feature.review ? { review: feature.review } : {}),
    status,
  }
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
  const reviewItems: RoadmapChecklistItem[] = []
  const mergedItems: RoadmapChecklistItem[] = []
  const runningItems: RoadmapChecklistItem[] = []
  const queued: RoadmapChecklistItem[] = []
  const active: RoadmapChecklistItem[] = []
  const blockedItems: RoadmapChecklistItem[] = []
  const archivedItems: RoadmapChecklistItem[] = []
  const done: RoadmapChecklistItem[] = []
  const invalid: RoadmapChecklistItem[] = []
  const seen = new Set<string>()
  let total = 0
  let doneTotal = 0
  let hiddenDone = 0
  let excluded = 0
  const stage = overlay?.roadmap === true && overlay.stage ? overlay.stage : undefined
  const isRunning = (id: string): boolean => {
    if (runningIDs.has(id)) return true
    const normalized = normalizeID(id)
    return normalized !== undefined && runningIDs.has(normalized)
  }

  features.forEach((feature, index) => {
    // A feature without a usable id cannot be opened, hidden or marked done.
    // Surface it under "Unknown" instead of dropping it from every count.
    if (!feature || typeof feature.id !== "string" || feature.id.length === 0) {
      invalid.push({
        id: `#${index + 1}`,
        ...(feature && typeof feature.title === "string" && feature.title ? { title: feature.title } : {}),
        status: "queued",
        unknown: true,
      })
      return
    }
    // A duplicate id would be counted twice while only one row can act on it.
    if (seen.has(feature.id)) {
      invalid.push({ ...item(feature, "queued"), unknown: true })
      return
    }
    seen.add(feature.id)

    const rawStatus = feature.status
    // Corrupt status data: the schema cannot classify it, so the run must not
    // start it (it ignores it like `blocked`). It is still visible — an entry
    // may never disappear — but in Unknown, never as queued work.
    if (!isKnownStatus(rawStatus)) {
      invalid.push({
        ...item(feature, "queued"),
        unknown: true,
        statusUnknown: typeof rawStatus === "string" && rawStatus.length > 0 ? rawStatus : "(missing)",
      })
      return
    }
    const status = normalizeStatus(rawStatus) as string

    if (status === "done") {
      total += 1
      doneTotal += 1
      if (hiddenIDs.has(feature.id)) {
        hiddenDone += 1
        return
      }
      done.push(item(feature, "done"))
      return
    }

    // Terminal-for-the-run statuses that are not `done` are archived history:
    // they are not part of the plan and must not inflate its total.
    if (EXCLUDED_STATUSES.has(status)) {
      excluded += 1
      archivedItems.push(item(feature, "archived"))
      return
    }

    total += 1

    // Review is not done and not queued: the work exists, the audit has not
    // verified it yet. It owns a counted state so the arithmetic stays honest,
    // but it must not inflate the progress bar.
    if (status === "in_review") {
      reviewItems.push(item(feature, "in_review"))
      return
    }

    // Merged is the audit gate: the code is in the trunk, but completion-audit has not
    // accepted it. It owns a counted state and never inflates progress.
    if (status === "merged") {
      mergedItems.push(item(feature, "merged"))
      return
    }

    // Blocked work is pending but not queued: the run will not pick it up until
    // the blocker clears, so presenting it as "up next" is a lie. It still owns
    // a counted state, so it can never become a ghost item either.
    if (status === "blocked") {
      blockedItems.push(item(feature, "blocked"))
      return
    }

    // Pending work is never filtered by `hidden`: hide is a done-block control,
    // and the 249/269 regression was exactly pending items disappearing while
    // the header still counted them.
    const rowRunning = status === "in_progress"
    // A real worker (worktree) or an `in_progress` row wins. The goal's stage
    // only elevates work the run can actually act on.
    const display: RoadmapPhase =
      rowRunning || isRunning(feature.id) || (stage !== undefined && stage === feature.id)
        ? "in_progress"
        : "queued"
    const row = item(feature, display)
    active.push(row)
    if (display === "in_progress") runningItems.push(row)
    else queued.push(row)
  })

  const accounted =
    doneTotal + reviewItems.length + mergedItems.length + runningItems.length + queued.length + blockedItems.length
  // `source` is read from the input itself, so the two identities below check
  // the loop rather than restating it: an entry that reaches no branch makes
  // `source` outgrow the sum, and a duplicate bucket makes `accounted` outgrow
  // `total`. Without this, `balanced` would be a tautology.
  const source = features.length
  const balanced =
    accounted === total && source === total + excluded + invalid.length

  return {
    review: reviewItems,
    merged: mergedItems,
    running: runningItems,
    queued,
    active,
    blocked: blockedItems,
    archived: archivedItems,
    done,
    doneCount: done.length,
    doneTotal,
    hiddenDone,
    source,
    total,
    excluded,
    invalid,
    balanced,
    // Only real completions count. An in-review item is still at risk of
    // failing the audit, so adding it here would lie about progress.
    progress: total + excluded > 0 ? `${doneTotal}/${total + excluded}` : "",
    percent: total + excluded > 0 ? Math.round((doneTotal / (total + excluded)) * 100) : 0,
    stage: stage && runningItems.some((row) => row.id === stage) ? stage : undefined,
  }
}

/** Immutable "remove from current view": add an id to the hidden set once. */
export function addHidden(hidden: Iterable<string>, id: string): string[] {
  const next = new Set(hidden)
  next.add(id)
  return [...next]
}
