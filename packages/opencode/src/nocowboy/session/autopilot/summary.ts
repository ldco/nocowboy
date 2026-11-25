import { type FailedDirective } from "@/nocowboy/roadmap/remediation"

/**
 * A roadmap read reduced to what the autopilot needs to decide whether the
 * run is finished, whether it is making progress, and which items may be
 * started together.
 */
export interface RoadmapSummary {
  /** Whether the file actually carries a `features` array (a real roadmap). */
  hasFeatures: boolean
  /** Features currently `in_progress`. */
  inProgress: string[]
  /** Features not yet `done`, in any status. */
  remaining: string[]
  /** Features with the reviewer: their own review has not passed yet. */
  inReview: string[]
  /** Features merged into the trunk and waiting for completion-audit. */
  merged: string[]
  /**
   * Merged features whose latest completion-audit verdict FAILED: the code is
   * in the trunk, so this is rework, not a new start. The pool schedules these
   * before fresh planned work; only a claim may provision a worktree, so a
   * failed audit can never create free-floating `in_progress` rows.
   *
   * Optional: a hand-built summary (tests, a caller without the field) simply
   * has no rework, and every consumer falls back to `[]`.
   */
  rework?: string[]
  /**
   * Items the roadmap marks `executable: false` — a registry/epic row that owns
   * no code, or a ticket whose "work" is a human decision. They are not
   * terminal (they stay in `remaining`), but a run must never provision a
   * worktree for them: doing so spends a worker's hour and a reviewer's hour on
   * a document that has nothing to implement.
   */
  notExecutable?: string[]
  /**
   * Features with a non-terminal status (not done/in_review/blocked/
   * abandoned/removed/cancelled) — the work a run may START now.
   */
  actionable: string[]
  /**
   * The actionable features whose declared `depends_on` are all `done`, in
   * roadmap order. This is the only set a run may start: dispatching an item
   * whose prerequisite is unfinished produces a worktree that has to be
   * abandoned — the failure that made a "parallel" run strictly sequential
   * while still paying for the batch.
   */
  ready: string[]
  /** How many features are `done` — shown in the live run indicator. */
  done: number
  /** Total feature count — shown in the live run indicator. */
  total: number
  /**
   * Blocked items, in roadmap order. They are critical unresolved work, not
   * history: the run may not finish while this list is non-empty.
   */
  blocked: string[]
  /** For each blocked id, the `depends_on` entries that are not done yet. */
  blockedUnmet: Record<string, string[]>
  /**
   * Blocked ids whose remediation marked an escalation (ADR-024). A human owes
   * the next move, so the machine frontier must not freeze behind them: the
   * batch selector keeps starting ready work while every remaining blocker is
   * escalated, and the run ends `human-blocked` only when nothing else is left.
   */
  escalated?: string[]
  /**
   * Normalized status per feature id, straight from the roadmap rows. The
   * slot pool must release on EVERY terminal status (`merged`, `done`,
   * `blocked`, `abandoned`, `removed`, `cancelled`); deriving status from the
   * active buckets alone classifies `abandoned`/`cancelled`/`removed` as
   * `planned` and leaks their slots forever.
   */
  statuses?: Record<string, string>
  /**
   * The roadmap's recorded note per id (a reviewer finding, an audit reason,
   * an abandonment note). The slot pool uses the last `BLOCKED at …` line, or
   * the last note line for any other terminal status, as the release reason —
   * so a freed slot never loses the exact recorded finding.
   */
  notes?: Record<string, string>
  /**
   * Ready items whose completion unblocks a blocked item (transitive). This
   * is the only work a run may start while a blocked item exists.
   */
  unblock: string[]
  /** In-progress features an audit failure assigned to a repair sequence. */
  remediations?: Array<{
    id: string
    agents: string[]
    reason: string
    why?: string
    attempts: number
    failed: FailedDirective[]
  }>
  /**
   * Declared touch zone per item: the files/subsystem named by its backlog
   * ticket plus the changed paths of the previous touch map. Present only
   * when at least one item declares a zone; an item without one is not
   * guessed at (the post-worker diff still checks it).
   */
  zones?: Record<string, string[]>
  /**
   * Declared `depends_on` per item. The touch map records a declared
   * dependency as its own overlap reason even when the zones are disjoint.
   */
  dependencies?: Record<string, string[]>
  /**
   * Every feature id in roadmap order. The slot pool claims in this order, so
   * a restart and a fresh process produce the same sequence of claims.
   */
  order?: string[]
  /**
   * Ids a dependency is satisfied for: `done` plus `merged` rows whose own
   * audit passed. The slot pool re-checks `depends_on` against this set before
   * it grants a slot, so a selector regression cannot violate ordering.
   */
  satisfied?: string[]
  /**
   * Features with no runnable `verify` directive (ADR-025). The merge gate
   * refuses such a feature, so the harness must not grant it a slot: the batch
   * selector excludes these and the slot pool re-checks them.
   */
  unverifiable?: string[]
}

export const EMPTY_ROADMAP: RoadmapSummary = {
  hasFeatures: false,
  inProgress: [],
  inReview: [],
  merged: [],
  remaining: [],
  actionable: [],
  ready: [],
  done: 0,
  total: 0,
  blocked: [],
  blockedUnmet: {},
  unblock: [],
  remediations: [],
  order: [],
  satisfied: [],
}

/**
 * Statuses that end an item's life for a run: `done` is finished, `blocked`
 * needs a human, `abandoned` was decided against, and `removed`/`cancelled`
 * were taken out of the plan (PuppetMaster4's roadmap carries a `removed`
 * phase, and while it counted as actionable the run could never be complete
 * and every continuation provisioned a worktree for work that no longer
 * exists — one worktree created and aborted per stage, 22 times in one run).
 */
export const TERMINAL_STATUSES = new Set(["done", "blocked", "abandoned", "removed", "cancelled"])

/**
 * A feature row we care about: its id, status, declared prerequisites and
 * whether a passing audit already covers it. `audited` exists so a merged
 * item that a scoped boundary audit verified can satisfy a dependent's
 * prerequisite for *scheduling* without being promoted to `done` — `done`
 * still requires the full completion sweep.
 */
export type RoadmapRow = {
  id: string
  status?: unknown
  deps: string[]
  audited: boolean
  /** A recorded audit verdict that did NOT pass: merged work awaiting rework. */
  auditFailed: boolean
  /** The remediation marker says this row waits for a human (ADR-024). */
  escalated: boolean
  /**
   * False when the roadmap marks the row `executable: false`: a registry/epic
   * or a decision ticket. Absent means executable, so every roadmap written
   * before this flag existed keeps its current behaviour.
   */
  executable: boolean
  note?: string
}

/**
 * The prerequisites a feature declares. Both spellings are accepted because
 * roadmaps in the wild use `depends_on` (the NoCowboy roadmap schema) and
 * `dependsOn` (the ralph story schema); anything else is treated as "no
 * declared prerequisites" rather than as an error that stops the run.
 */
export function depsOf(feature: unknown): string[] {
  if (!feature || typeof feature !== "object") return []
  const item = feature as { depends_on?: unknown; dependsOn?: unknown }
  const raw = item.depends_on ?? item.dependsOn
  if (!Array.isArray(raw)) return []
  return raw.filter((dep): dep is string => typeof dep === "string" && dep.length > 0)
}
