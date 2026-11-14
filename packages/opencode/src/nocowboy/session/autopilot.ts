/**
 * Autopilot — the harness half of an unsupervised goal run.
 *
 * An agent cannot cross the turn boundary: when the model stops producing tool
 * calls the turn ends (SessionPrompt.runLoop breaks via the plan-followup path).
 * So a goal run that must "keep going" needs the *harness* to inject the next
 * step. This module is that injection:
 *
 *  - `shouldContinue` is the pure gate (unit-testable, no I/O).
 *  - `buildContinuation` builds the synthetic user message the loop persists to
 *    restart itself. The message is marked `synthetic: true` so it is never
 *    confused with something the human typed.
 */
import path from "path"
import { readRoadmapMerged } from "@/nocowboy/roadmap/archive"
import { hasRunnableVerify } from "@/nocowboy/roadmap/verify"
import { MessageID, PartID, type SessionID } from "@/session/schema"
import type { MessageV2 } from "@/session/message-v2"
import { ROADMAP_PARALLEL_MAX, formatMaxTurns, type Goal } from "./goal"
import type { AuditLast } from "@/nocowboy/roadmap/audit-attempts"
import { roadmapGate } from "./stage-machine" // nocowboy_change - deterministic stage gate
import { isKnownStatus, normalizeStatus } from "@/nocowboy/roadmap/status"
import { buildTouchMap, previousChangedPaths, readDeclaredZone, type TouchMap } from "@/nocowboy/roadmap/touch-map"
import type { TaskWorktreeInfo } from "@/nocowboy/roadmap/task-worktree"
import { stepSlots, type SlotRelease } from "@/nocowboy/roadmap/slot-pool" // nocowboy_change - durable slot pool
import type { ExhaustedTask } from "@/nocowboy/roadmap/worker-session" // nocowboy_change - stuck reviews gate new work

/**
 * Default cap on automatic continuations within one turn, used when a goal does
 * not supply its own budget. A goal's `maxTurns` (the `/autopilot --max-turns`)
 * overrides it, so a long run is bounded by the goal budget rather than by this
 * constant.
 */
export const AUTO_CONTINUE_MAX = 8

/** Consecutive continuations on one unchanged stage before a stall warning. */
export const STALL_ESCALATE = 6
/** Consecutive continuations on one unchanged stage before the run stops. */
export const STALL_STOP = 12

/**
 * Width used in instruction text. Absent/zero/non-finite means sequential;
 * the stored goal's default (DEFAULT_ROADMAP_PARALLEL) is applied by callers.
 */
function batchWidth(parallel?: number): number {
  const width = Math.floor(parallel ?? 1)
  if (!Number.isFinite(width) || width < 1) return 1
  return Math.min(width, ROADMAP_PARALLEL_MAX)
}

import { remediationOf, remediationSteps, type FailedDirective, type RemediationAgent } from "@/nocowboy/roadmap/remediation"

export namespace Autopilot {
  /**
   * Durable metrics run id for the active roadmap goal.
   *
   * New goals carry a generated `runId`; a goal persisted before this feature
   * falls back to a deterministic id derived from its creation time, so a
   * restart still writes into one run instead of starting a fresh bucket.
   */
  export function metricsRunId(goal: Goal | undefined): string | undefined {
    if (!goal?.roadmap) return undefined
    return goal.runId ?? `run-legacy-${goal.createdAt}`
  }

  /**
   * Deterministic stop for an autonomous run whose process is stale.
   *
   * The lifecycle tools already refuse to mutate when the executable on disk has
   * been replaced, but a model can work around a refused tool with raw `git` or
   * a hand-edited roadmap. The stop therefore has to be harness-level: the
   * moment the running binary no longer matches the disk, no further autonomous
   * step is allowed. This is a pure predicate so the rule is testable without a
   * filesystem.
   */
  // Process-local stale latch. Pausing the persisted goal would force the human
  // to re-arm the run after every restart; instead a stale process stops its own
  // turns, and the goal (still auto:true on disk) resumes in the fresh process.
  const staleHalted = new Set<string>()

  export function markStaleHalt(sessionID: string): void {
    staleHalted.add(sessionID)
  }

  export function isStaleHalted(sessionID: string): boolean {
    return staleHalted.has(sessionID)
  }

  export function clearStaleHalt(sessionID: string): void {
    staleHalted.delete(sessionID)
  }

  export function staleBuildStop(input: { stale: string | undefined; auto: boolean }): { stop: boolean; text?: string } {
    if (!input.auto || !input.stale) return { stop: false }
    return {
      stop: true,
      text: [
        input.stale,
        "",
        "Roadmap/autopilot run paused: the state machine that would merge and audit stages is stale. Nothing was changed by this stop.",
        "Restart the harness (and the TUI attached to it), then resume the run. Do not merge with raw git or edit docs/roadmap.json by hand.",
      ].join("\n"),
    }
  }

  /**
   * Whether the loop should inject a continuation for the active goal.
   *
   * The goal has already been judged at this point (met / impossible / budget
   * exhausted return "break" before we get here), so this only decides the
   * plain case: the model stopped on its own, autopilot is on, we are under the
   * per-turn cap, and nothing newer is already queued.
   */
  export function shouldContinue(input: {
    auto: boolean
    /** The model finished its turn (finish reason is not "tool-calls"/"unknown"). */
    stopped: boolean
    /** The processor returned "stop" (blocked or errored) — do not override that. */
    blocked: boolean
    continues: number
    max?: number
    followupPending: boolean
    /**
     * A routed handoff chain owns this turn. The chain is its own driver: a
     * routed turn already continues the session under the target agent, so an
     * autopilot continuation would be a SECOND driver for the same work and
     * re-inject the goal condition the chain was handed. That is the
     * 2026-11-10 loop: a goal kept re-sending a task a routed turn was already
     * executing.
     */
    handoffActive?: boolean
    /**
     * An open escalation routed to the human with `blocking: true` (P0). The
     * loop must not spin another step while nobody has decided: the escalation
     * is a recorded blocker, and continuing costs tokens on work that may be
     * invalidated by the answer (ADR-015 §3).
     */
    blockingEscalation?: boolean
  }): boolean {
    const max = input.max ?? AUTO_CONTINUE_MAX
    if (!input.auto) return false
    if (!input.stopped) return false
    if (input.blocked) return false
    if (input.blockingEscalation) return false
    if (input.followupPending) return false
    if (input.handoffActive) return false
    return input.continues < max
  }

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

  const EMPTY_ROADMAP: RoadmapSummary = {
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
  const TERMINAL_STATUSES = new Set(["done", "blocked", "abandoned", "removed", "cancelled"])

  /**
   * A feature row we care about: its id, status, declared prerequisites and
   * whether a passing audit already covers it. `audited` exists so a merged
   * item that a scoped boundary audit verified can satisfy a dependent's
   * prerequisite for *scheduling* without being promoted to `done` — `done`
   * still requires the full completion sweep.
   */
  type RoadmapRow = {
    id: string
    status?: unknown
    deps: string[]
    audited: boolean
    /** A recorded audit verdict that did NOT pass: merged work awaiting rework. */
    auditFailed: boolean
    /** The remediation marker says this row waits for a human (ADR-024). */
    escalated: boolean
    note?: string
  }

  /**
   * The prerequisites a feature declares. Both spellings are accepted because
   * roadmaps in the wild use `depends_on` (the NoCowboy roadmap schema) and
   * `dependsOn` (the ralph story schema); anything else is treated as "no
   * declared prerequisites" rather than as an error that stops the run.
   */
  function depsOf(feature: unknown): string[] {
    if (!feature || typeof feature !== "object") return []
    const item = feature as { depends_on?: unknown; dependsOn?: unknown }
    const raw = item.depends_on ?? item.dependsOn
    if (!Array.isArray(raw)) return []
    return raw.filter((dep): dep is string => typeof dep === "string" && dep.length > 0)
  }

  /**
   * Reduce a parsed roadmap to its summary. A roadmap is "complete" for an
   * autopilot run once there are features and none are actionable — every item
   * is terminal, so there is nothing left to run.
   */
  export function roadmapSummaryFrom(json: unknown): RoadmapSummary {
    const features = (json as { features?: unknown } | undefined)?.features
    if (!Array.isArray(features)) return EMPTY_ROADMAP
    const rows = features
      .filter((f): f is { id?: unknown } => {
        if (!f || typeof f !== "object") return false
        return typeof (f as { id?: unknown }).id === "string"
      })
      .map((f): RoadmapRow => ({
        id: (f as { id: string }).id,
        status: normalizeStatus((f as { status?: unknown }).status),
        deps: depsOf(f),
        audited: (f as { review?: { audit?: { ok?: unknown } } }).review?.audit?.ok === true,
        escalated: (() => {
          const record = remediationOf(f) as
            | ({ escalation_pending?: unknown; escalated_at?: unknown } & Record<string, unknown>)
            | undefined
          return record?.escalation_pending !== undefined || typeof record?.escalated_at === "string"
        })(),
        auditFailed: (() => {
          const audit = (f as { review?: { audit?: unknown } }).review?.audit
          if (!audit || typeof audit !== "object") return false
          return (audit as { ok?: unknown }).ok !== true
        })(),
        ...(typeof (f as { notes?: unknown }).notes === "string" && (f as { notes: string }).notes.trim().length > 0
          ? { note: (f as { notes: string }).notes }
          : {}),
      }))
    if (rows.length === 0) return EMPTY_ROADMAP
    const byStatus = (status: string) => rows.filter((f) => f.status === status).map((f) => f.id)
    const remaining = rows.filter((f) => f.status !== "done").map((f) => f.id)
    const inReview = byStatus("in_review")
    const merged = byStatus("merged")
    // In-review work is not startable: the audit must accept it first. It is
    // also not terminal, so it keeps the run from declaring the roadmap done.
    // An unrecognized status is corrupt data: the run ignores it (like
    // `blocked`) instead of starting work it cannot classify. It stays in
    // `remaining` so it is not lost, and `validateRoadmap` reports it.
    const runnable = (f: RoadmapRow) =>
      isKnownStatus(f.status) && !TERMINAL_STATUSES.has(String(f.status)) && f.status !== "in_review" && f.status !== "merged"
    const actionable = rows.filter(runnable).map((f) => f.id)
    const doneIDs = new Set(byStatus("done"))
    // Scheduling satisfaction is deliberately wider than `done`: a merged item
    // whose own proof passed an audit (full or scoped) is in the trunk, so a
    // dependent may start against it. The status is still `merged` — only the
    // full completion audit promotes it, and the run cannot end while any
    // merged row remains (see `roadmapComplete`). Without this, a dependency
    // boundary could never release after a scoped audit, which is exactly the
    // expensive full sweep the scoped audit exists to avoid.
    const satisfiedIDs = new Set([
      ...doneIDs,
      ...rows.filter((f) => f.status === "merged" && f.audited).map((f) => f.id),
    ])
    const ready = rows
      .filter(runnable)
      .filter((f) => f.deps.every((dep) => satisfiedIDs.has(dep)))
      .map((f) => f.id)
    const done = doneIDs.size
    const blocked = byStatus("blocked")
    const blockedSet = new Set(blocked)
    const byId = new Map(rows.map((row) => [row.id, row]))
    // Only blocked rows can be escalated: a merged rework row is still machine work.
    const escalated = blocked.filter((id) => byId.get(id)?.escalated === true)
    // A failed verdict on a merged row is rework, not a fresh item: the code is
    // already in the trunk and only a claim (≤ width) may touch it again.
    const rework = merged.filter((id) => byId.get(id)?.auditFailed === true)
    const blockedUnmet: Record<string, string[]> = {}
    for (const id of blocked) {
      blockedUnmet[id] = (byId.get(id)?.deps ?? []).filter((dep) => !doneIDs.has(dep))
    }
    // Every normalized status and every recorded note, not only the blocked
    // ones: `abandoned`/`cancelled`/`removed` are terminal too, and a claim
    // whose row carries one of them must release its slot.
    const statuses: Record<string, string> = {}
    const notes: Record<string, string> = {}
    for (const row of rows) {
      if (typeof row.status === "string") statuses[row.id] = row.status
      const note = row.note?.trim()
      if (note) notes[row.id] = note
    }
    // The ready frontier that actually unblocks the blocked set: walk each
    // blocked item's unfinished dependencies until a startable item is found.
    const readySet = new Set(ready)
    const unblock = new Set<string>()
    const visit = (id: string, seen: Set<string>) => {
      if (seen.has(id)) return
      seen.add(id)
      for (const dep of byId.get(id)?.deps ?? []) {
        if (doneIDs.has(dep)) continue
        if (readySet.has(dep)) unblock.add(dep)
        else visit(dep, seen)
      }
    }
    for (const id of blocked) visit(id, new Set())
    const unblockIDs = rows.map((row) => row.id).filter((id) => unblock.has(id))
    const remediations = features.flatMap((feature) => {
      if (!feature || typeof feature !== "object") return []
      const id = typeof (feature as { id?: unknown }).id === "string" ? (feature as { id: string }).id : ""
      const record = remediationOf(feature)
      if (!id || !record) return []
      const failed: FailedDirective[] = Array.isArray(record.failed)
        ? record.failed
            .filter((item) => item && typeof item === "object" && typeof item.target === "string")
            .map((item) => ({
              type: ["file", "grep", "cmd", "unknown"].includes(String(item.type))
                ? (String(item.type) as FailedDirective["type"])
                : ("unknown" as const),
              target: String(item.target),
              ...(typeof item.output === "string" ? { output: item.output } : {}),
            }))
        : []
      return [
        {
          id,
          kind: record.kind === "human" ? "human" : "machine",
          agents: (Array.isArray(record.agents) ? record.agents : []).filter((agent) =>
            ["architect", "planner", "worker", "reviewer"].includes(agent),
          ),
          reason: typeof record.reason === "string" ? record.reason : "",
          why: typeof record.why === "string" ? record.why : undefined,
          attempts: record.attempts,
          failed,
        },
      ]
    })
    const dependencies: Record<string, string[]> = {}
    for (const row of rows) if (row.deps.length > 0) dependencies[row.id] = [...row.deps]
    // Computed from the raw feature rows: `RoadmapRow` keeps only scheduling
    // facts, and a feature with no runnable proof cannot merge (ADR-025). Only
    // STARTABLE work is listed: a done/blocked/merged row is not a claim
    // candidate, so it must not be reported as work a human owes proof for.
    const rawById = new Map<string, unknown>()
    for (const feature of features) {
      if (feature && typeof feature === "object" && typeof (feature as { id?: unknown }).id === "string") {
        rawById.set((feature as { id: string }).id, feature)
      }
    }
    const unverifiable = rows
      .filter((row) => runnable(row))
      .filter((row) => !hasRunnableVerify(rawById.get(row.id)))
      .map((row) => row.id)
    return {
      hasFeatures: true,
      inProgress: byStatus("in_progress"),
      inReview,
      ...(rework.length > 0 ? { rework } : {}),
      merged,
      remaining,
      actionable,
      ready,
      done,
      total: rows.length,
      blocked,
      blockedUnmet,
      ...(escalated.length > 0 ? { escalated } : {}),
      ...(Object.keys(statuses).length > 0 ? { statuses } : {}),
      ...(Object.keys(notes).length > 0 ? { notes } : {}),
      unblock: unblockIDs,
      remediations,
      ...(Object.keys(dependencies).length > 0 ? { dependencies } : {}),
      order: rows.map((row) => row.id),
      satisfied: rows.filter((row) => satisfiedIDs.has(row.id)).map((row) => row.id),
      ...(unverifiable.length > 0 ? { unverifiable } : {}),
    }
  }

  /**
   * The items a run may start right now, in roadmap order, at most `width`.
   *
   * Width is a cap, not a promise: a roadmap where every item depends on the
   * previous one has exactly one ready item, and the harness must say so
   * instead of provisioning a batch of worktrees whose prerequisites are not
   * done. When nothing is ready (an unfinished prerequisite that is blocked or
   * abandoned, a dependency id that does not exist, or a cycle) the run falls
   * back to ONE item so it never wedges — a cycle is a roadmap bug, not a
   * reason to stop, and never a reason to dispatch four doomed worktrees.
   */
  export function batch(summary: RoadmapSummary, width: number): string[] {
    const w = batchWidth(width)
    // An unverifiable feature cannot merge, so a slot spent on it is pure cost
    // (ADR-025). Excluded here at the admission source; the slot pool re-checks
    // the same set, so a selector regression cannot claim it either.
    const ineligible = new Set(summary.unverifiable ?? [])
    // The touch map is built from `summary.ready`/`summary.unblock`, so the
    // exclusions must live on the summary the window sees, not only on the
    // candidate list passed alongside it.
    const eligibleSummary: RoadmapSummary =
      ineligible.size === 0
        ? summary
        : {
            ...summary,
            ready: summary.ready.filter((id) => !ineligible.has(id)),
            unblock: summary.unblock.filter((id) => !ineligible.has(id)),
          }
    // Blocked work gates the queue: start only the ready dependencies that
    // unblock it, never unrelated planned work. A blocked item with no
    // unfinished dependency needs a decision, not a worker.
    if (summary.blocked.length > 0) {
      const window = firstTouchWindow(eligibleSummary.unblock, eligibleSummary, w)
      if (window.length > 0) return window
      // ADR-024: when every remaining blocker is escalated, a human owes the
      // next move and the machine frontier must keep moving — otherwise one
      // human-blocked item stops the whole roadmap.
      const escalated = new Set(summary.escalated ?? [])
      if (!summary.blocked.every((id) => escalated.has(id))) return []
      const rework = (summary.rework ?? []).filter((id) => !ineligible.has(id))
      const candidates = [...rework, ...eligibleSummary.ready.filter((id) => !rework.includes(id))]
      return candidates.length > 0 ? firstTouchWindow(candidates, eligibleSummary, w) : []
    }
    // Rework leads: a failed completion-audit is a regression in the trunk, and
    // it must not wait behind fresh planned items. `ready` follows; an item in
    // both sets appears once.
    const rework = (summary.rework ?? []).filter((id) => !ineligible.has(id))
    const candidates =
      rework.length > 0 ? [...rework, ...eligibleSummary.ready.filter((id) => !rework.includes(id))] : eligibleSummary.ready
    if (candidates.length > 0) return firstTouchWindow(candidates, eligibleSummary, w)
    return summary.actionable.filter((id) => !ineligible.has(id)).slice(0, 1)
  }

  /**
   * The touch map of the candidates a run may start, or undefined when no item
   * declares a zone. This is the batch-selection half of the precheck: declared
   * files/subsystems are compared before any worktree is provisioned.
   */
  export function batchTouchMap(summary: RoadmapSummary, width: number): TouchMap | undefined {
    const w = batchWidth(width)
    const candidates = summary.blocked.length > 0 ? summary.unblock : summary.ready
    if (candidates.length === 0) return undefined
    const zones = summary.zones
    if (!zones) return undefined
    const items = candidates.map((id) => ({
      id,
      declared: zones[id] ?? [],
      dependsOn: summary.dependencies?.[id] ?? [],
    }))
    if (items.every((item) => item.declared.length === 0)) return undefined
    return buildTouchMap({ items, width: w })
  }

  /**
   * The first parallel window: candidates that do not touch the same declared
   * zone. An overlapping second item is deferred to a later batch instead of
   * being provisioned next to the first.
   */
  function firstTouchWindow(candidates: string[], summary: RoadmapSummary, width: number): string[] {
    const map = batchTouchMap(summary, width)
    if (!map) return candidates.slice(0, width)
    return map.windows[0] ?? []
  }

  /** The slot pool after one step: who holds a slot, who was released. */
  export interface SlotPoolBatch {
    /**
     * Every active claim in roadmap order. This is the work in flight — the
     * set the continuation names and the harness provisions worktrees for.
     */
    active: string[]
    /** Ids claimed by this step: the items whose work may START now. */
    claimed: string[]
    /** Claims ended by this step (merged, blocked, abandoned…). */
    released: SlotRelease[]
    /** Slots still free after the step. */
    free: number
  }

  /**
   * The roadmap status of one item, computed from the summary's buckets. An id
   * the summary cannot classify is undefined: a stale claim must not be
   * mistaken for `done` (which would release its slot silently).
   */
  function summaryStatus(summary: RoadmapSummary, id: string): string | undefined {
    // The row's own normalized status is the truth. The bucket derivation below
    // is only a fallback for a hand-built summary: it cannot distinguish
    // `abandoned`/`cancelled`/`removed` from `planned` (all are non-actionable
    // and non-done), which would keep their claims forever (AC2).
    const status = summary.statuses?.[id]
    if (status) return status
    if (summary.merged.includes(id)) return "merged"
    if (summary.blocked.includes(id)) return "blocked"
    if (summary.inReview.includes(id)) return "in_review"
    if (summary.inProgress.includes(id)) return "in_progress"
    const known = summary.order ? summary.order.includes(id) : summary.remaining.includes(id)
    if (!known) return undefined
    return summary.remaining.includes(id) ? "planned" : "done"
  }

  /** The last recorded reason line of a note, if the roadmap has one. */
  function recordedReason(note: string | undefined): string | undefined {
    if (!note) return undefined
    const lines = note.split("\n").map((line) => line.trim()).filter((line) => line.length > 0)
    const blocked = [...lines].reverse().find((line) => line.startsWith("BLOCKED at "))
    if (blocked) return blocked
    return lines.length > 0 ? lines[lines.length - 1] : undefined
  }

  /**
   * The exact reason a claim releases its slot. A recorded note from the
   * roadmap wins (a reviewer finding, an audit reason, an abandonment note);
   * for a blocked item the unmet dependencies are the fallback. The reason is
   * never invented when the roadmap has one.
   */
  function releaseReasonFor(summary: RoadmapSummary, id: string): string | undefined {
    const recorded = recordedReason(summary.notes?.[id])
    if (recorded) return recorded
    if (!summary.blocked.includes(id)) return undefined
    const unmet = summary.blockedUnmet[id] ?? []
    return unmet.length > 0
      ? `blocked: unmet dependencies: ${unmet.join(", ")}`
      : "blocked: no unfinished dependency — it needs a decision/spec before it can run"
  }

  /**
   * One slot-pool step: release finished claims, adopt in-flight work, then
   * fill every free slot from the batch selector (`batch()` is the admission
   * source — it stays the only decider of WHICH item is ready).
   *
   * The pool is durable per project: a restart reads the same claims and never
   * claims an item that is already in flight. `fill: false` records releases
   * but grants no new slot, which is how completion-audit keeps new work out while it
   * is pending. A stuck review (spent subagent retry budget) has the same
   * effect: the harness releases finished claims and starts nothing until the
   * blocker is resolved.
   */
  export function poolBatch(input: {
    root: string
    summary: RoadmapSummary
    width: number
    /** `in_progress` rows the roadmap already names. Defaults to the summary. */
    inProgress?: string[]
    /** Items with an existing task worktree (durable in-flight evidence). */
    existingWorktrees?: string[]
    /**
     * Whether `existingWorktrees` is the COMPLETE open-worktree set. Only then
     * may a claim with no worktree be released: an unknown set would release
     * live work. Isolation-off runs cannot answer this and never reconcile.
     */
    worktreeEvidence?: boolean
    /** Completion audit is pending: release finished claims, claim nothing new. */
    fill?: boolean
    /** Items whose subagent retry budget is spent: claim nothing new. */
    stuckReviews?: readonly ExhaustedTask[]
    now?: string
  }): SlotPoolBatch {
    const width = batchWidth(input.width)
    const inProgress = input.inProgress ?? input.summary.inProgress
    // in_review is in flight: its claim must survive a lost pool file and it
    // must never be replaced by a fresh planned item while the review is open.
    //
    // With the COMPLETE worktree set known, the worktree is the only honest
    // evidence of work in flight. An `in_progress`/`in_review` row with no
    // worktree is a ghost (a demotion, a dead start, an aborted run): adopting it
    // would spend a slot on work nobody is doing and, past the width, freeze the
    // refill for the whole pool — the PM4 incident where 28 ghost rows left zero
    // free slots.
    const inFlight =
      input.worktreeEvidence === true
        ? [...new Set(input.existingWorktrees ?? [])]
        : [...new Set([...inProgress, ...input.summary.inReview, ...(input.existingWorktrees ?? [])])]
    const stuck = input.stuckReviews ?? []
    const admission = batch(input.summary, width)
    // The order fallback keeps a hand-built summary (tests, a caller without
    // the new field) deterministic without inventing a different sequence.
    const order =
      input.summary.order && input.summary.order.length > 0
        ? input.summary.order
        : [...new Set([...inFlight, ...input.summary.inReview, ...input.summary.merged, ...input.summary.actionable])]
    // Statuses must cover the durable claims, not only this step's candidates:
    // an item promoted to `done` by completion-audit has to release its slot too, and
    // `done` rows are in none of the summary's active buckets.
    const statuses: Record<string, string | undefined> = {}
    const ids = new Set([
      ...order,
      ...admission,
      ...inFlight,
      ...input.summary.inReview,
      ...input.summary.merged,
      ...input.summary.blocked,
    ])
    for (const id of ids) statuses[id] = summaryStatus(input.summary, id)
    // A release reason for every id that has one: the recorded note first (a
    // blocked finding, an abandonment note), the blocked fallback otherwise.
    const reasons: Record<string, string> = {}
    for (const id of ids) {
      const reason = releaseReasonFor(input.summary, id)
      if (reason) reasons[id] = reason
    }
    const plan = stepSlots({
      root: input.root,
      width,
      order,
      admission,
      statuses,
      inFlight,
      reasons,
      ...(input.summary.order ? { known: input.summary.order } : {}),
      ...(input.summary.dependencies ? { deps: input.summary.dependencies } : {}),
      ...(input.summary.satisfied ? { satisfied: input.summary.satisfied } : {}),
      ...(input.summary.unverifiable ? { ineligible: input.summary.unverifiable } : {}),
      ...(input.fill === false || stuck.length > 0 ? { fill: false } : {}),
      ...(input.worktreeEvidence === true ? { reconcileClaims: true } : {}),
      now: input.now ?? new Date().toISOString(),
    })
    return { active: plan.active, claimed: plan.claimed, released: plan.released, free: plan.free }
  }

  /**
   * The roadmap item the run is on right now: the first `in_progress` item, or
   * the first actionable one when nothing is in progress. Returns undefined for
   * a custom (non-roadmap) goal or an unreadable roadmap — the indicator then
   * shows the mode and turn without inventing a stage.
   */
  export function currentStage(summary: RoadmapSummary): string | undefined {
    if (!summary.hasFeatures) return undefined
    return roadmapGate({
      hasFeatures: summary.hasFeatures,
      actionable: summary.actionable,
      inProgress: summary.inProgress,
      inReview: summary.inReview,
      merged: summary.merged,
    }).item
  }

  /**
   * The remaining work as a checklist for the sidebar: the actionable items
   * with `in_progress`/`pending` status, in roadmap order. This is what the
   * "Roadmap" sidebar section renders (reusing TodoItem), so the list a run is
   * walking through is visible while it runs.
   */
  export function actionItems(summary: RoadmapSummary): { id: string; status: string }[] {
    const inProgress = new Set(summary.inProgress)
    const inReview = new Set(summary.inReview)
    const merged = new Set(summary.merged)
    return [...summary.inReview, ...summary.merged, ...summary.actionable].map((id) => ({
      id,
      status: merged.has(id) ? "merged" : inReview.has(id) ? "in_review" : inProgress.has(id) ? "in_progress" : "pending",
    }))
  }

  /**
   * Display info for a goal's live indicator: the current roadmap stage, the
   * done/total progress, and the actionable checklist. Undefined when the goal
   * is not a roadmap run or the roadmap cannot be read, so callers omit the
   * fields instead of guessing.
   */
  export async function goalStage(
    root: string,
    goal: Goal,
  ): Promise<{ stage?: string; done: number; total: number; items: { id: string; status: string }[] } | undefined> {
    if (!goal.roadmap) return undefined
    const summary = await readRoadmap(root)
    if (!summary.hasFeatures) return undefined
    const stage = currentStage(summary)
    return { stage, done: summary.done, total: summary.total, items: actionItems(summary) }
  }

  /**
   * Whether a roadmap autopilot run may end. It is not enough that every item
   * is terminal: the whole-roadmap audit (completion-audit) must have covered the last
   * merge. `auditDue` is true while a merge is unaudited or the done-count has
   * moved past the last passing audit, so a run that finishes its final item
   * still has to pass the audit before the goal is cleared. This is the gate
   * that prevents "roadmap complete" from hiding an unaudited final merge.
   */
  export function runShouldEnd(goal: Goal, summary: RoadmapSummary, auditDue: boolean): boolean {
    return goal.roadmap === true && roadmapComplete(summary) && !auditDue
  }

  /**
   * Whether the run has no machine work left and only escalated items remain.
   *
   * This is the honest end of a self-healing run (ADR-024): the harness did
   * everything it could, a human owes the next move, and the run must say so
   * instead of spinning until the turn budget or reporting "done".
   */
  export function humanBlockedStop(summary: RoadmapSummary): { stop: boolean; items: string[]; text?: string } {
    if (!summary.hasFeatures) return { stop: false, items: [] }
    const escalated = new Set(summary.escalated ?? [])
    const unverifiable = summary.unverifiable ?? []
    // An unescalated blocker still needs the harness to try a machine fix first.
    if (summary.blocked.some((id) => !escalated.has(id))) return { stop: false, items: [] }
    // In-flight and merged work is machine work even when its feature lacks a
    // runnable proof: an in_progress/in_review worker is doing real work, so the
    // run must not stop while it is active. Unverifiable only removes the work
    // the run may START (the actionable/unblock/rework frontier), not the work
    // already claimed.
    const blockedSet = new Set(summary.blocked)
    const unverifiableSet = new Set(unverifiable)
    const machineWork = [
      ...summary.inProgress,
      ...summary.inReview,
      ...summary.merged,
      ...summary.actionable.filter((id) => !unverifiableSet.has(id)),
      ...summary.unblock.filter((id) => !unverifiableSet.has(id)),
      ...(summary.rework ?? []).filter((id) => !unverifiableSet.has(id)),
    ].filter((id) => !blockedSet.has(id))
    if (machineWork.length > 0) return { stop: false, items: [] }
    const items = [...summary.blocked, ...unverifiable.filter((id) => !summary.blocked.includes(id))]
    if (items.length === 0) return { stop: false, items: [] }
    const verifyNote =
      unverifiable.length > 0
        ? ` ${unverifiable.length} ready item(s) lack a runnable verify directive: ${unverifiable.join(", ")}. Author the proof in the backlog ticket and run \`nocowboy roadmap backfill-verify\`.`
        : ""
    return {
      stop: true,
      items,
      text: `Roadmap run paused: ${items.length} item(s) need a human — ${items.join(", ")}. The rest of the roadmap has no machine work left.${verifyNote}`,
    }
  }

  /** True when a readable roadmap has no actionable items left. */
  export function roadmapComplete(summary: RoadmapSummary): boolean {
    return roadmapGate({
      hasFeatures: summary.hasFeatures,
      actionable: summary.actionable,
      inProgress: summary.inProgress,
      inReview: summary.inReview,
      merged: summary.merged,
      blocked: summary.blocked,
    }).complete
  }

  /**
   * Whether the LLM judge is needed to decide the goal. A roadmap goal is
   * decided deterministically from the roadmap, so the transcript-only judge is
   * skipped while the roadmap is readable — that removes the false-positive
   * "met" stop that ended a run at the R01 → R02 boundary. A custom goal, or a
   * roadmap goal whose roadmap cannot be read, still needs the judge.
   */
  export function judgeRequired(roadmap: boolean, summary: RoadmapSummary): boolean {
    return !roadmap || !summary.hasFeatures
  }

  /**
   * Best-effort read of the project roadmap. Never throws: a missing or
   * unreadable file degrades to "no known roadmap" so a run without one still
   * works (same degradation as ADR-005).
   */
  export async function readRoadmap(root: string): Promise<RoadmapSummary> {
    // Active + finished: progress and the audit baseline count the whole
    // history, so archiving done features cannot rewind the run.
    const merged = readRoadmapMerged(root)
    if (merged.error || !merged.data) return EMPTY_ROADMAP
    return withDeclaredZones(root, roadmapSummaryFrom(merged.data), merged.data)
  }

  /**
   * Attach each actionable item's declared zone: the ticket's files/subsystem
   * plus what the previous touch map says the item actually changed. Best-effort
   * by design — an unreadable ticket contributes nothing, it never stops a run.
   */
  function withDeclaredZones(root: string, summary: RoadmapSummary, data: { features?: Array<{ id?: unknown; source?: unknown }> }): RoadmapSummary {
    if (!summary.hasFeatures || summary.actionable.length === 0) return summary
    const sources = new Map<string, string>()
    for (const feature of data.features ?? []) {
      if (typeof feature?.id === "string" && typeof feature.source === "string") sources.set(feature.id, feature.source)
    }
    const previous = previousChangedPaths(root)
    const zones: Record<string, string[]> = {}
    // Only the items a batch could actually start need a zone: an item that is
    // not ready cannot be compared at selection, and reading every ticket in a
    // large roadmap would add I/O to every turn for no decision.
    for (const id of new Set([...summary.ready, ...summary.unblock])) {
      const zone = new Set<string>(previous[id] ?? [])
      for (const file of readDeclaredZone(root, sources.get(id))) zone.add(file)
      if (zone.size > 0) zones[id] = [...zone].sort()
    }
    if (Object.keys(zones).length === 0) return summary
    return { ...summary, zones }
  }

  /**
   * The deterministic stage instruction carried by every continuation. It
   * encodes the review gate at the harness level: while a roadmap item is
   * `in_progress`, the run must finish and get it reviewed before starting
   * another one.
   */
  /**
   * React to a stage that never changes across continuations. A run that keeps
   * working the same in-progress stage turn after turn is either legitimately
   * large or stuck; after STALL_ESCALATE the run is warned to make a decision,
   * and after STALL_STOP the harness stops injecting so it cannot burn tokens
   * forever on a wedged stage.
   */
  export function stallAction(input: {
    key: string
    previous?: { key: string; count: number }
  }): { action: "continue" | "escalate" | "stop"; count: number } {
    if (!input.key) return { action: "continue", count: 0 }
    const count = input.previous && input.previous.key === input.key ? input.previous.count + 1 : 1
    if (count >= STALL_STOP) return { action: "stop", count }
    if (count >= STALL_ESCALATE) return { action: "escalate", count }
    return { action: "continue", count }
  }

  /** The shape of an open escalation the run instruction needs (ADR-015). */
  export interface OpenEscalation {
    id: string
    severity: "P0" | "P1" | "P2"
    reason: string
    target?: string
    blocking?: boolean
  }

  const ESCALATION_RANK: Record<OpenEscalation["severity"], number> = { P0: 0, P1: 1, P2: 2 }

  /**
   * ADR-015: an open escalation is work, not a badge. It is delivered as the
   * first block of every run instruction, most severe first. The agent must
   * reproduce the cause and close it with evidence, or leave it open with the
   * exact missing decision — never close it by eyeball, never file a duplicate.
   *
   * A blocking P0 is the stop-gate owner: `shouldContinue` returns false before
   * this text is reached, so the loop waits instead of spending tokens on work
   * the answer may invalidate.
   */
  export function escalationInstruction(escalations: readonly OpenEscalation[]): string {
    if (escalations.length === 0) return ""
    const ordered = [...escalations].sort((a, b) => ESCALATION_RANK[a.severity] - ESCALATION_RANK[b.severity])
    const lines = [
      "<open-escalations>",
      `OPEN ESCALATIONS: ${ordered.length}. This is recorded blocker work, not a note: resolve it before starting new work.`,
    ]
    for (const item of ordered) {
      lines.push(
        `- ${item.severity} ${item.id}${item.blocking ? " (blocking)" : ""}${item.target ? ` -> ${item.target}` : ""}: ${item.reason}`,
      )
    }
    lines.push(
      "For each: REPRODUCE the cause first. Still broken -> fix it, then close with `nutausik_escalation_resolve` carrying the evidence (command output, commit SHA, re-check result). Already gone -> close with that same evidence. Never close without proof, and never file a duplicate of one you are working on.",
      "A blocking P0 stops the autonomous loop until a human acknowledges or resolves it. Do not start a new item while it is open.",
      "</open-escalations>",
    )
    return lines.join("\n")
  }

  /** The strong nudge injected once a stage looks stalled. */
  export function escalationText(): string {
    return [
      "STALL WARNING: this stage has not changed for several turns.",
      "Decide now — either finish it (implement, test, reviewer-confirmed,",
      "worktree review → reviewer → finish → merged), mark it blocked with the exact missing piece,",
      "or /goal clear.",
      "Do not keep repeating the same step.",
    ].join("\n")
  }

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
    queue?: {
      pendingMerges: string[]
      claims: Array<{ item: string; runnerId: string; worktree?: string }>
      liveRunners: number
    }
    /**
     * Open escalations (ADR-015). Delivered first: a recorded blocker outranks
     * roadmap discovery, and the agent must resolve it with evidence instead of
     * silently starting the next item.
     */
    escalations?: readonly OpenEscalation[]
    /**
     * Items whose subagent retry budget is spent (harness-computed from the
     * durable records). Such an item cannot reach a verdict or a merge until
     * that agent is resumed by hand, so no new roadmap item may start beside
     * it — a stuck review is a blocker, not a free slot.
     */
    stuckReviews?: readonly ExhaustedTask[]
  }): string {
    const escalationBlock = escalationInstruction(input.escalations ?? [])
    const lines = ["<roadmap-preflight>", ...(escalationBlock ? [escalationBlock, ""] : []), input.health]
    const stuckReviews = input.stuckReviews ?? []
    // An in_review item is unfinished work: its reviewer has not produced a
    // verdict yet, so the run must finish that review (or unblock it) before it
    // starts anything else. Leaving it out is how a ticket with a dead reviewer
    // was invisible and the run took the next planned item instead.
    const inFlight = new Set([
      ...input.inProgress,
      ...input.inReview,
      ...input.worktrees.map((item) => item.id),
    ])
    lines.push("", "Where the previous process stopped:")
    if (input.inProgress.length > 0) lines.push(`- in_progress in docs/roadmap.json: ${input.inProgress.join(", ")}`)
    if (input.worktrees.length === 0) {
      lines.push("- open task worktrees: none")
    } else {
      lines.push("- open task worktrees:")
      for (const item of input.worktrees) {
        const dirty = item.dirty?.length ?? 0
        const commits = item.commits ?? 0
        lines.push(
          `  - ${item.id}: ${dirty} uncommitted file(s), ${commits} commit(s) on ${item.branch} — ${item.directory}`,
        )
      }
    }
    if (input.inReview.length > 0) lines.push(`- with the reviewer (in_review): ${input.inReview.join(", ")}`)
    if (input.merged.length > 0) lines.push(`- merged, awaiting completion-audit: ${input.merged.join(", ")}`)
    if (input.queue) {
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
    }

    if (stuckReviews.length > 0) {
      lines.push("", "BLOCKED — subagent retry budget exhausted (fix this before any new item):")
      for (const stuck of stuckReviews) {
        lines.push(
          `- ${stuck.item}: ${stuck.agent} interrupted ${stuck.attempts}/${stuck.max} times — resume that ${stuck.agent} with the recorded finding, or mark the item blocked with it`,
        )
      }
    }
    if (input.insideWorktree) {
      lines.push(
        "",
        "This session runs inside a task worktree. Finish only this item; do not touch the trunk roadmap.",
      )
    } else if (inFlight.size > 0) {
      lines.push(
        "",
        `RESUME FIRST: continue ${[...inFlight].join(", ")} from the state above. Do not start a planned item while this work is open.`,
        "Inspect each open worktree (`git status --short`, `git log --oneline -5`) and continue from its uncommitted files and commits; never reset or discard them.",
        "A merge/audit comes after the in-flight work: finish these items (reviewer → worktree review → worktree finish), then run completion_audit. Do NOT run completion-audit or merge another item first.",
      )
      if (input.inReview.length > 0) {
        lines.push(
          `REVIEW GATE: ${input.inReview.join(", ")} ${input.inReview.length === 1 ? "is" : "are"} with the reviewer — resume that reviewer, record the verdict and merge the item before starting new work.`,
        )
      }
    } else {
      lines.push("", "Nothing is in progress and no task worktree is open. Start the next ready batch.")
    }
    if (input.merged.length > 0) {
      lines.push(
        `Merged items await completion-audit (${input.merged.join(", ")}); the audit runs only after the in-flight items above are finished.`,
      )
    }
    // One deterministic next step, computed from the same facts. Resuming a run
    // must be a read, not a rediscovery: the conductor acts on this line.
    lines.push(
      "",
      input.insideWorktree
        ? "NEXT STEP: finish this item in its worktree (reviewer → worktree review → worktree finish); do not touch the trunk roadmap."
        : stuckReviews.length > 0
          ? `NEXT STEP: unblock ${[...new Set(stuckReviews.map((stuck) => stuck.item))].join(", ")} first — resume the recorded agent with the finding or mark the item blocked; no new item may start while it is stuck.`
          : inFlight.size > 0
            ? `NEXT STEP: resume ${[...inFlight].join(", ")} first — finish their review and merge them, then the completion audit promotes merged work to done.`
            : input.merged.length > 0
            ? "NEXT STEP: run the completion audit (completion_audit action=run) — it promotes the merged items to done without sweeping the archive."
            : "NEXT STEP: start the next ready batch.",
    )
    lines.push("</roadmap-preflight>")
    return lines.join("\n")
  }

  /**
   * The resume check every continuation starts with. A process can die (crash,
   * kill, freeze) in the middle of an item, so the next process must continue
   * that item instead of taking the next unstarted roadmap entry. The durable
   * signals of interrupted work are the in-progress status, a prepared task
   * branch/worktree, uncommitted files in it, and the item's task progress.
   */
  export function resumeInstruction(): string {
    return [
      "RESUME FIRST — an interrupted run continues; it never restarts from the top of the list:",
      '1. worktree(action="status"): an existing branch/worktree for an item is work already in flight, not free work.',
      "2. docs/roadmap.json: any `in_progress` item is where the previous process stopped. Resume THAT item before anything else.",
      "2b. Any `in_review` item is with its reviewer: unfinished work, not a free slot. Resume that reviewer, record the verdict and merge it before taking the next item.",
      "3. In that worktree run `git status --short` and `git log --oneline -5`: uncommitted edits and task-branch commits are progress to continue, not work to discard.",
      "4. The item's NUTAUSIK task (nutausik_task_progress) names the next unfinished step — resume there.",
      "Never start a new roadmap item while an in_progress or in_review item, an existing task branch/worktree, or uncommitted item work exists.",
      "If a worker already ran for the item, continue it with task_id (or review its output); do not launch a second worker from scratch.",
      "Once the interrupted item is merged (or genuinely blocked and aborted), THEN take the next item.",
    ].join("\n")
  }

  /**
   * The exact continuation for a run picked up in a new session or a resumed
   * turn.
   *
   * This is deliberately NOT the conductor template and NOT the "resume first"
   * discovery checklist: those bootstrap a run the harness has no state for.
   * Once the harness knows the roadmap, the in-flight items and the prepared
   * worktrees, making the model re-derive them is pure token waste. State the
   * facts, name the batch, restate the gate — that is the whole message.
   */
  export function resumeHandoff(input: {
    condition: string
    turn: number
    maxTurns: number
    /**
     * Work already in flight: the slot pool's active claims (inherited and
     * this run's), not only the roadmap's `in_progress` rows. An in-flight item
     * keeps its row `planned` until it merges, so the status column alone
     * reports "nothing in progress" for a full pool.
     */
    inProgress: string[]
    /** Items the harness claimed in this step: the only new work that may start. */
    batch: string[]
    /** The subset of `batch` this step claimed (stated apart from resumed work). */
    claimed?: readonly string[]
    parallel?: number
    /** Pre-rendered isolated-worktree protocol (see isolationInstruction). */
    isolation?: string
    /** Pre-rendered repair routing for audit failures (see remediationInstruction). */
    remediation?: string
    /** The session this run moved from, when it was adopted by a new task. */
    transferredFrom?: string
    /** The whole-roadmap audit is pending — no new work may start. */
    auditDue?: boolean
    /** Pre-rendered blocked-work routing (see blockedInstruction). */
    blocked?: string
    /** Harness-resolved health + resume state (see `preflightInstruction`). */
    preflight?: string
    /** Open escalations (ADR-015) — first priority inside the continuation. */
    escalations?: readonly OpenEscalation[]
  }): string {
    const width = batchWidth(input.parallel)
    const escalationBlock = escalationInstruction(input.escalations ?? [])
    // Work this run inherited or was already doing, apart from what it claimed
    // this step: a brand-new run has nothing to "resume", only a batch to start.
    const carried = input.inProgress.filter((id) => !(input.claimed ?? []).includes(id))
    // A caller that names in-flight work without naming what it claimed still
    // must not be told "nothing is in progress": everything listed is resumed.
    const resumed = carried.length === 0 && input.batch.length === 0 ? input.inProgress : carried
    return [
      `<roadmap-continue turn="${input.turn}/${formatMaxTurns(input.maxTurns)}">`,
      ...(input.transferredFrom
        ? [`This session continues the roadmap run that was active in session ${input.transferredFrom}; the goal and its turn counter moved here.`]
        : ["This session continues the roadmap run that is already in flight."]),
      `Goal (unchanged — do not re-arm or restart it): "${input.condition}"`,
      ...(escalationBlock ? [escalationBlock] : []),
      resumed.length > 0
        ? `In progress — resume exactly these first: ${resumed.join(", ")}.`
        : input.batch.length > 0
          ? `Nothing is in progress. The batch to start now: ${input.batch.join(", ")}.`
          : "Nothing is in progress and no item is ready — report the exact blocker instead of inventing work.",
      ...(input.claimed && input.claimed.length > 0 && resumed.length > 0
        ? [`Newly claimed by the harness in this step: ${input.claimed.join(", ")}. Start these beside the resumed work — they are the only new items this run may start; never start an item the harness did not claim.`]
        : []),
      ...(input.blocked ? [input.blocked] : []),
      ...(input.batch.length > 0 || input.inProgress.length > 0
        ? [
            `Slot pool (width ${width}): one worker and one worktree per item, every worker call in ONE assistant message, merges one at a time.`,
            "A slot frees the moment its item is merged (or blocked/abandoned): the harness immediately claims the next ready item in roadmap order and names it in the next continuation — once the resume barrier is drained. Never wait for the rest of the pool, and never start an item the continuation did not claim.",
            ...(resumed.length > 0 && input.batch.length === 0
              ? [
                  "RESUME BARRIER: this run claims no new item until every item above has merged, been blocked or been aborted. A merge frees its slot, but the freed slot stays empty while the barrier holds.",
                ]
              : []),
            "Completion audit still alone promotes merged work to done; it runs when the pool drains (nothing ready) or at a boundary and does not hold items that are still in flight.",
          ]
        : []),
      ...(input.preflight ? [input.preflight] : []),
      ...(input.isolation ? [input.isolation] : []),
      ...(input.remediation ? [input.remediation] : []),
      "Gate (per item, independent of the batch): worker → in_review → that item's reviewer with evidence → review_verdict → APPROVED enqueues and merges (merged) → completion-audit → completed. REJECTED resumes the SAME worker; two review cycles, then blocked with the exact finding. Do not mark an item done yourself; the audit promotes it. Do not start the next batch before the audit passes.",
      ...(input.auditDue
        ? [
            "Merged work awaits completion-audit. It runs automatically at the turn boundary; start no new work until it passes. Call completion_audit(action=\"run\") only if the automatic run could not produce a verdict, and report what it returned.",
          ]
        : []),
      "</roadmap-continue>",
    ].join("\n")
  }

  export function stageInstruction(
    /** Work in flight: pool active claims, not only roadmap `in_progress` rows. */
    inProgress: string[],
    parallel = 1,
    auditDue = false,
    blocked = false,
    inReview: readonly string[] = [],
    stuckReviews: readonly ExhaustedTask[] = [],
    /** Newly claimed this step; the only new work the conductor may start. */
    claimed: readonly string[] = [],
  ): string {
    // A spent review budget is the first blocker: the item cannot progress on
    // its own, so the continuation must not tell the conductor to start a
    // batch. This is the turn-boundary half of the same gate `poolBatch`
    // enforces with `fill: false`.
    if (stuckReviews.length > 0) {
      const items = [...new Set(stuckReviews.map((stuck) => stuck.item))]
      return [
        "BLOCKED — subagent retry budget exhausted (fix this before any new item):",
        ...stuckReviews.map(
          (stuck) =>
            `- ${stuck.item}: ${stuck.agent} interrupted ${stuck.attempts}/${stuck.max} times — resume that ${stuck.agent} with the recorded finding, or mark the item blocked with it`,
        ),
        `NEXT STEP: unblock ${items.join(", ")} first — no new item may start while it is stuck.`,
      ].join("\n")
    }
    const stage = stageCore(inProgress, parallel, auditDue, blocked, claimed)
    // A review in flight is named without forbidding the batch: the other
    // slots are independent, but this item's reviewer must not be forgotten.
    if (inReview.length === 0) return stage
    return [
      `REVIEW GATE: ${inReview.join(", ")} ${inReview.length === 1 ? "is" : "are"} with the reviewer — resume that reviewer, record the verdict and merge the item before starting new work.`,
      stage,
    ].join("\n")
  }

  function stageCore(
    inProgress: string[],
    parallel: number,
    auditDue: boolean,
    blocked: boolean,
    claimed: readonly string[] = [],
  ): string {
    if (blocked && inProgress.length === 0) {
      return "Blocked work is open. Do NOT start a new item: resolve the blocker described below first (a dependency, or an architect/planner decision), then reopen the item."
    }
    if (auditDue) {
      if (inProgress.length > 0) {
        return [
          `A merged stage is awaiting the whole-roadmap audit, but these items are still in_progress: ${inProgress.join(", ")}.`,
          "Approve any in-flight work once its reviewer passes; worktree review records in_review, and the harness finish moves only approved merged work to merged — never done, and never an unmerged item.",
          "Then run the audit. Do NOT start a new item.",
        ].join("\n")
      }
      return [
        "The run has drained: merged work is waiting for completion-audit.",
        "It runs automatically at this turn boundary and inside a draining worktree finish, so do NOT schedule it as a separate step and do NOT start a new worktree.",
        "Only if the audit could not run (or its last verdict is FAILED at an unchanged HEAD) call completion_audit(action=\"run\") yourself, then report its real verdict — never the word \"pending\".",
      ].join("\n")
    }
    const width = batchWidth(parallel)
    if (inProgress.length > 0) {
      if (width > 1) {
        return [
          `Items in flight (slot pool): ${inProgress.join(", ")}. Their roadmap rows may still read \`planned\` until they merge — this list, not the status column, is the work in flight.`,
          ...(claimed.length > 0
            ? [`Newly claimed by the harness in this step: ${claimed.join(", ")}. Start these beside the resumed work; never start an item the harness did not claim.`]
            : ["The resume barrier is still open: finish the listed work before any new item may start."]),
          `This run keeps up to ${width} independent items in flight (one slot each), one worker and one worktree per item.`,
          "Dispatch a worker now for any listed item that has none yet; for a worker that already finished, start that item's reviewer immediately instead of launching a second worker. Issue the pool's worker calls in ONE assistant message so they run concurrently.",
          "The harness advances each item independently: a finished worker goes to in_review, its reviewer runs next, and an APPROVED verdict enqueues and merges that item — a fast item never waits for the slowest worker. A merged item frees its slot, and the harness claims the next ready item at once when the resume barrier is drained. Per-item review is not an integration review; cross-item protection is depends_on + the merge queue + completion-audit. Completion audit alone promotes merged work to done and runs when the pool drains.",
        ].join("\n")
      }
      return [
        `A stage is still in progress in docs/roadmap.json: ${inProgress.join(", ")}.`,
        "Finish it — implement, test, call worktree review (in_review), get it reviewer-confirmed, then run worktree finish, which moves it to merged.",
        "Do NOT mark it done yourself. Do NOT start another roadmap item until completion-audit promotes it.",
      ].join("\n")
    }
    if (width > 1) {
      return [
        `No roadmap item is in progress. Start the next batch of up to ${width} independent items:`,
        "one worker and one worktree per item, all worker task calls in ONE assistant message so they run concurrently.",
        "Then review each item as soon as its worker finishes — do not wait for the whole batch — and let the merge queue merge approved items in roadmap order. The pool is the width cap, never a wave and never a review barrier: every freed slot is refilled from the next ready item.",
      ].join("\n")
    }
    return [
      "No roadmap item is in progress. Start the next planned item as a full stage:",
      "implement (worker) → worktree review (in_review) → reviewer gate → worktree finish (merged) → completion-audit → done.",
    ].join("\n")
  }

  /**
   * The deterministic isolation protocol carried by every continuation. The
   * harness prepares the worktrees (see TaskWorktree.ensure at the call site);
   * this text only tells the conductor where they are and what must happen
   * before the item may be marked done. It is explicit because the default
   * failure mode — a worker editing the human's working tree because nobody
   * passed `directory` — is exactly what isolation exists to prevent.
   */
  /**
   * Routing for an audit failure. One line per repair step, in order, with the
   * exact evidence. The auto agent dispatches the agents; it does not decide
   * the plan from prose. A failure without a plan is exactly the "report and
   * forget" behaviour this exists to kill.
   */
  export function remediationInstruction(
    remediations: Array<{
      id: string
      kind?: string
      agents: string[]
      reason: string
      why?: string
      attempts: number
      failed?: FailedDirective[]
    }>,
  ): string {
    if (remediations.length === 0) return ""
    const lines = ["REMEDIATION REQUIRED — completion-audit failed; fix these before starting any new item:"]
    for (const item of remediations) {
      lines.push(`- ${item.id} (attempt ${item.attempts}/3): ${item.reason}${item.why ? ` — ${item.why}` : ""}`)
      const steps = remediationSteps(
        {
          kind: item.kind === "human" ? "human" : "machine",
          agents: item.agents as RemediationAgent[],
          failed: item.failed ?? [],
          reason: item.reason,
        },
        item.attempts,
      )
      for (const step of steps) lines.push(`  ${step}`)
    }
    lines.push(
      "If the item has no worktree (an audit re-opened a merged item), start one with worktree(action=\"start\", id=\"<item>\") and run every step there. Never edit the trunk for an audit repair.",
      "Each worker must commit a WIP checkpoint (its own files only) after every green fast gate and before a full gate; an interrupted attempt must leave its work on the item branch, not only in the working tree.",
      "For a budget/reality failure, the inner loop is the single failing directive (one route/spec); run the full gate once before review.",
      "If a task returns interrupted or \"Tool execution aborted\", resume it (task_id, or re-call task in the same worktree/directory — the harness records and resumes it). Never dispatch a second worker for an item that already has one.",
      'Dispatch every step with directory="<the item\'s worktree>"; the same worker/reviewer sessions are resumed by task_id. The reviewer PASS is recorded with worktree(action="approve") — which refuses unless the reviewer ran in that worktree — then the harness finishes. Do not start a new batch while any remediation is unresolved.',
    )
    return lines.join("\n")
  }

  /**
   * Routing for blocked work. Blocked is unresolved critical work, never
   * archived history: the conductor must resolve the blocker before starting
   * anything else. The unmet dependencies are the concrete work; with none, the
   * blocker is a decision/spec gap that needs an architect/planner.
   */
  export function blockedInstruction(summary: RoadmapSummary): string {
    if (summary.blocked.length === 0) return ""
    const escalated = new Set(summary.escalated ?? [])
    const awaitingHuman = summary.blocked.filter((id) => escalated.has(id))
    const actionableBlockers = summary.blocked.filter((id) => !escalated.has(id))
    const lines = ["BLOCKED WORK — unresolved critical items, NOT history (never archive or ignore them):"]
    for (const id of summary.blocked) {
      const unmet = summary.blockedUnmet[id] ?? []
      if (escalated.has(id)) {
        lines.push(`- ${id}: ESCALATED — waiting for a human; the harness must not retry it the same way`)
        continue
      }
      lines.push(
        unmet.length > 0
          ? `- ${id}: unmet dependencies: ${unmet.join(", ")}`
          : `- ${id}: no unfinished dependency — needs a decision/spec`,
      )
    }
    if (summary.unblock.length > 0) {
      lines.push(`Startable dependencies that unblock them: ${summary.unblock.join(", ")}.`)
    }
    if (actionableBlockers.length > 0) {
      lines.push(
        "Do NOT start unrelated planned work. Work the startable dependencies first; when they are done, move the blocked item back to `planned` and build it.",
        "If a blocked item has no unfinished dependency, dispatch architect/planner to produce the missing decision/spec and a runnable verify directive. Only a human decision may leave it blocked.",
      )
    }
    if (awaitingHuman.length > 0) {
      lines.push(
        `Escalated items (${awaitingHuman.join(", ")}) are the human's move, not a reason to idle: continue the rest of the roadmap and leave them blocked.`,
      )
    }
    return lines.join("\n")
  }

  export function isolationInstruction(input: {
    enabled: boolean
    parallel: number
    inProgress: string[]
    worktrees: TaskWorktreeInfo[]
    error?: string
    /** Uncommitted trunk changes outside roadmap metadata. */
    dirty?: string[]
    /** The session already runs inside an isolated task worktree. */
    inside?: boolean
    /** Whole-roadmap audit is pending: in-flight items may finish, no new work. */
    auditDue?: boolean
  }): string {
    if (!input.enabled) {
      return [
        "ISOLATION OFF (--no-isolate): implement in the current workspace.",
        "Keep the roadmap gate unchanged: implement → worktree review → reviewer → worktree finish (merged) → completion-audit → done.",
        "Parallel batches need one worktree per item, so without isolation this run is sequential.",
      ].join("\n")
    }
    if (input.inside) {
      return [
        "This session already runs inside an isolated task worktree.",
        "Work here; do not create a nested worktree. Finish the item from the primary worktree (worktree finish refuses a linked worktree).",
      ].join("\n")
    }
    if (input.error) {
      return [
        `ISOLATED WORKTREE UNAVAILABLE: ${input.error}`,
        "Do not fake isolation. Work in the current workspace for this stage and record the reason in the task log.",
      ].join("\n")
    }
    if (input.worktrees.length === 0) {
      const width = batchWidth(input.parallel)
      return width > 1
        ? `ISOLATED WORKTREES: none prepared yet. Start up to ${width} independent items; call worktree(action="start", id="<item>") for each and dispatch all their workers in ONE assistant message.`
        : "ISOLATED WORKTREES: none prepared yet. Start the next item; the harness will provision it on the next continuation."
    }
    const width = batchWidth(input.parallel)
    const lines = ["ISOLATED TASK WORKTREES (mandatory):"]
    for (const item of input.worktrees) {
      lines.push(`- ${item.id}: directory="${item.directory}" branch="${item.branch}"${item.base ? ` base="${item.base}"` : ""}`)
    }
    if (input.dirty && input.dirty.length > 0) {
      lines.push(
        `WARNING: the main workspace has uncommitted changes outside roadmap metadata: ${input.dirty.slice(0, 12).join(", ")}${input.dirty.length > 12 ? ", …" : ""}.`,
        "finish refuses to merge over them, and they may be the human's own uncommitted work.",
        "Do NOT move, stash, revert or commit changes you did not make yourself. If YOU created edits in the trunk by mistake, move only those into the item worktree. Otherwise stop and report the blocking files so the human can commit or stash them.",
      )
    }
    lines.push(
      'Pass the item directory to BOTH subagents: task(subagent_type: "worker", directory: "<dir>", ...) and the same for reviewer.',
      "A worker without `directory` edits the human's working tree — that is a failed stage, not isolation.",
      `Call worktree(action="review", id="<item>") before the reviewer runs. After it passes, call worktree(action="approve", id="<item>"); the harness runs finish and moves the item to merged, never done.`,
      'If an auto-finish reports a rebase conflict, resolve it inside the worktree and call approve again (then finish manually if needed). If the item is blocked/abandoned, call worktree(action="abort", id="<item>").',
      input.auditDue
        ? [
            "COMPLETION AUDIT IS PENDING: do not start new items or worktrees. These items are already in flight; the harness audits the whole roadmap over all their merges.",
            "Review the existing worker results now (one reviewer call per item in ONE message). Re-run a worker only for an item that has no completed worker yet — never launch a second worker for work that already ran. Then approve the items one at a time in roadmap order; the harness finishes and merges them.",
          ].join("\n")
        : width > 1
          ? [
              `SLOT POOL (width ${width}): launch one worker per item listed above in ONE assistant message. Task calls in the same message run concurrently — launching one worker, waiting for its report, and only then launching the next makes the run sequential and wastes the width.`,
              `Review each item as soon as its worker finishes — never wait for the whole pool. When several are ready, issue their reviewer calls in one message; each item's verdict and merge are independent. A merged item frees its slot and the harness claims the next ready item in roadmap order: start only the items the continuation names. Per-item review is not an integration review: depends_on, the merge queue and completion-audit are the cross-item protection.`,
            ].join("\n")
          : "Sequential run: approve this item so the harness finishes and merges it before starting the next one.",
    )
    return lines.join("\n")
  }

  /**
   * Completion audit: the second of the two-stage post-merge audit. Merge gate (merge integrity) is
   * inside worktree finish and always runs; this one is the expensive
   * whole-roadmap functional check in the merged trunk. The harness blocks
   * starting new work until it passes (in-flight items may still finish), so the
   * text is not a suggestion.
   */
  export function auditInstruction(input: {
    pending: boolean
    merged?: number
    last?: AuditLast
    inProgress?: string[]
    /** The harness already failed this audit at the same HEAD/done state. */
    manual?: boolean
  }): string {
    if (!input.pending) return ""
    if (input.inProgress && input.inProgress.length > 0) {
      return [
        `POST-MERGE AUDIT PENDING: a merged stage is awaiting the audit, but these items are still in_progress: ${input.inProgress.join(", ")}.`,
        "Approve any in-flight work once its reviewer passes; worktree review records in_review, and the harness finish moves only approved merged work to merged — never done, and never an unmerged item.",
        "Then run completion_audit(action=\"run\"). Its verify directives are skipped while an item is in_progress, so an audit now would be a false pass.",
      ].join("\n")
    }
    if (input.manual) {
      if (input.last?.interrupted && (input.last.interruptedStreak ?? 1) >= 3) {
        // Three interrupted attempts at the same (head, done, mode) made no
        // progress. Telling the model to run the same audit again is what spun
        // PM4 for 2 h 03 min; name the cause and the cure instead.
        return [
          "COMPLETION AUDIT IS STUCK — escalation P1:",
          `The audit was interrupted ${input.last.interruptedStreak ?? 1} times at the same HEAD and done-count without reaching a verdict.`,
          `reason: ${input.last.interruptedReason ?? "the verifier never reached a verdict"}`,
          "Re-running it unchanged will fail the same way, so the harness stopped the automatic retry.",
          "Fix the cause first: raise NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS, or split the heavy verify directive into smaller commands. Do not promote anything yourself; the harness audits again once the trunk state or the limits change.",
        ].join("\n")
      }
      if (input.last?.ok) {
        return [
          "AUDIT ALREADY RAN AT THIS HEAD:",
          "The last verdict was a SCOPED PASS (an early boundary signal). It verified the merged-since-last scope but did not promote anything; merged work still needs the full completion audit.",
          "If nothing is ready, wait for the run to drain so the completion audit can promote the merged work; do not re-run the scoped audit unchanged.",
        ].join("\n")
      }
      return [
        "POST-MERGE AUDIT REQUIRED (completion-audit):",
        "The last audit FAILED at this exact HEAD and done-count; the harness will not re-run it unchanged.",
        "Fix the trunk, then run completion_audit(action=\"run\") manually. Do not start new worktrees; in-flight items may finish and merge.",
      ].join("\n")
    }
    return [
      "POST-MERGE AUDIT REQUIRED (completion-audit):",
      ...(input.merged ? [`${input.merged} merge(s) have landed since the last passing roadmap audit.`] : []),
      'Run completion_audit(action="run") in the trunk now. It must PASS before you start a new worktree; in-flight items may finish and merge.',
      "If it fails, fix the trunk and run it again. Never mark a failed audit as passed, and never promote an item to done yourself.",
      ...(input.last && !input.last.ok ? ["The last recorded audit FAILED."] : []),
    ].join("\n")
  }

  /** The harness ran completion-audit itself and it passed. */
  export function auditPassedText(input: { done: number; total: number; durationMs: number }): string {
    return [
      `COMPLETION AUDIT PASSED — ${input.done}/${input.total} done features verified in the trunk (${(input.durationMs / 1000).toFixed(1)}s).`,
      "The post-merge gate is clear; you may start the next roadmap item.",
    ].join("\n")
  }

  /** The harness ran completion-audit itself and it failed. */
  export function auditFailedText(input: { done: number; total: number; output?: string; timedOut?: boolean }): string {
    const tail = (input.output ?? "").trimEnd().split("\n").slice(-40).join("\n")
    return [
      `COMPLETION AUDIT FAILED — the whole-roadmap verifier failed in the trunk (${input.done}/${input.total} done)${input.timedOut ? " (timeout)" : ""}.`,
      "Do NOT start new work. Fix the trunk, then run completion_audit(action=\"run\") again.",
      ...(tail ? ["", "--- last audit output ---", tail] : []),
    ].join("\n")
  }

  /**
   * A scoped (dependency-boundary) audit passed. It is an early signal, not a
   * completion verdict: the text must never read as a full PASS, or merged work
   * would look settled while the promotion gate is still closed.
   */
  export function auditScopedPassedText(input: {
    scope: { features: string[]; mergedSinceLast: string[]; dependents: string[]; reason: string }
    durationMs: number
    directives: number
  }): string {
    return [
      `SCOPED AUDIT PASSED — early signal only (${input.scope.features.length} feature(s), ${input.directives} directive(s), ${(input.durationMs / 1000).toFixed(1)}s).`,
      `scope: ${input.scope.reason}`,
      "This is NOT a completion audit: nothing was promoted to done and merged work is still pending the full sweep at the end of the run.",
      "The dependency boundary is clear; continue with the next ready item.",
    ].join("\n")
  }

  /**
   * A completion audit passed: it verified the merged work in flight plus its
   * one-hop dependents and promoted them. It is a real verdict (unlike the
   * scoped early signal), but it is not the whole-archive sweep — say both.
   */
  export function auditCompletionPassedText(input: {
    scope: { features: string[]; mergedSinceLast: string[]; dependents: string[]; reason: string }
    promoted: string[]
    returned: string[]
    /** Merged rows that could not be promoted (no runnable proof). */
    notPromoted?: string[]
    done: number
    total: number
    durationMs: number
    directives: number
  }): string {
    const skipped = input.notPromoted ?? []
    return [
      `COMPLETION AUDIT PASSED — completion audit of the merged work in flight (${input.directives} directive(s), ${(input.durationMs / 1000).toFixed(1)}s).`,
      `scope: ${input.scope.reason}`,
      ...(input.promoted.length > 0
        ? [`promoted to done: ${input.promoted.join(", ")} (roadmap: ${input.done}/${input.total} done).`]
        : [
            skipped.length > 0
              ? `Nothing was promoted: ${skipped.join(", ")} have no verifiable proof (a merged row needs a runnable verify directive and a merge-audit artifact).`
              : "Nothing was promoted: no merged row was verifiable in this scope.",
          ]),
      ...(input.promoted.length > 0 && skipped.length > 0
        ? [`not promoted (no verifiable proof): ${skipped.join(", ")}`]
        : []),
      ...(input.returned.length > 0 ? [`failed the audit (rework, stays merged): ${input.returned.join(", ")}`] : []),
      "The post-merge gate is clear; you may start the next roadmap item. The finished archive was not re-swept.",
    ].join("\n")
  }

  /** A completion audit failed: the merged work in flight was routed back. */
  export function auditCompletionFailedText(input: {
    scope: { features: string[]; mergedSinceLast: string[]; dependents: string[]; reason: string }
    returned: string[]
    reopened: string[]
    output?: string
    timedOut?: boolean
  }): string {
    const tail = (input.output ?? "").trimEnd().split("\n").slice(-40).join("\n")
    return [
      `COMPLETION AUDIT FAILED — the completion audit found a regression in the merged work in flight${input.timedOut ? " (timeout)" : ""}.`,
      `scope: ${input.scope.reason}`,
      ...(input.returned.length > 0 ? [`failed the audit (rework, stays merged): ${input.returned.join(", ")}`] : []),
      ...(input.reopened.length > 0 ? [`re-opened done feature(s) for a fix: ${input.reopened.join(", ")}`] : []),
      "Do NOT start new work and do not start a new batch. Fix the trunk, then let the harness re-run the audit.",
      ...(tail ? ["", "--- last audit output ---", tail] : []),
    ].join("\n")
  }

  /** A scoped boundary audit failed: affected features were routed back. */
  export function auditScopedFailedText(input: {
    scope: { features: string[]; mergedSinceLast: string[]; dependents: string[]; reason: string }
    returned: string[]
    reopened: string[]
    output?: string
    timedOut?: boolean
  }): string {
    const tail = (input.output ?? "").trimEnd().split("\n").slice(-40).join("\n")
    return [
      `SCOPED AUDIT FAILED — the boundary check found a regression${input.timedOut ? " (timeout)" : ""}.`,
      `scope: ${input.scope.reason}`,
      ...(input.returned.length > 0 ? [`failed the audit (rework, stays merged): ${input.returned.join(", ")}`] : []),
      ...(input.reopened.length > 0 ? [`re-opened done feature(s) for a fix: ${input.reopened.join(", ")}`] : []),
      "Do NOT start new work. Fix the trunk, then let the harness re-run the audit.",
      ...(tail ? ["", "--- last scoped audit output ---", tail] : []),
    ].join("\n")
  }

  /** The instruction appended as a synthetic user message to keep the run going. */
  export function continuationText(input: {
    condition: string
    turn: number
    maxTurns: number
    /**
     * Measured repository state at the end of the previous turn. The text uses
     * it to forbid re-running work that already happened: a continuation that
     * only says "the goal is not met" invites the model to repeat the same
     * verification, which is exactly what the 2026-11-10 loop did.
     */
    evidence?: string
    /** Work in flight: pool active claims (see stageInstruction). */
    inProgress?: string[]
    /** Newly claimed this step (the only new work that may start). */
    claimed?: readonly string[]
    escalate?: boolean
    parallel?: number
    isolation?: string
    audit?: string
    remediation?: string
    auditDue?: boolean
    /** Pre-rendered blocked-work routing (see blockedInstruction). */
    blocked?: string
    /** Items with the reviewer: unfinished work the continuation must name. */
    inReview?: readonly string[]
    /** Items whose subagent retry budget is spent: the run must not start new work. */
    stuckReviews?: readonly ExhaustedTask[]
    /** A roadmap run: carries the scope wall and the resume-before-new-work check. */
    roadmap?: boolean
    /**
     * Whether to inject the full scope+resume briefing. Only the very first
     * turn of a run needs it: by the next turn the conductor has the protocol
     * in context and the harness has already resolved the exact batch, so
     * repeating the discovery checklist makes it re-read worktree/git state
     * every turn (wasted tokens). Defaults to true for callers that do not opt
     * out.
     */
    full?: boolean
  }): string {
    return [
      `<autopilot-continue turn="${input.turn}/${input.maxTurns}">`,
      `The session goal is not met yet: "${input.condition}".`,
      ...(input.evidence ? [input.evidence] : []),
      "Continue working autonomously toward it. Do the next concrete step now.",
      "- Do not ask the user to continue and do not stop to confirm.",
      "- Start with a tool call: no preamble, no plan narration, no self-reflection on what you are about to do.",
      "- Do NOT re-run verification that already passed. If the work above is complete, report completion and stop; if blocked, name the exact blocker and stop.",
      "- Verify progress with real commands (tests, lint, build) only for work this turn actually changes.",
      ...(input.roadmap
        ? input.full === false
          ? [
              "Stay in scope: only docs/roadmap.json items (status planned/in_progress).",
              "The isolated-worktree block below IS the in-flight work the harness resolved: continue it. Do not re-derive state with worktree/git sweeps.",
              "A named worktree may carry partial work — resume that worker (task_id) instead of launching a second one from scratch.",
            ]
          : [scopeInstruction(), resumeInstruction()]
        : []),
      stageInstruction(
        input.inProgress ?? [],
        input.parallel ?? 1,
        input.auditDue === true,
        !!input.blocked,
        input.inReview ?? [],
        input.stuckReviews ?? [],
        input.claimed ?? [],
      ),
      ...(input.blocked ? [input.blocked] : []),
      ...(input.isolation ? [input.isolation] : []),
      ...(input.audit ? [input.audit] : []),
      ...(input.remediation ? [input.remediation] : []),
      ...(input.escalate ? [escalationText()] : []),
      "- If the goal is genuinely impossible or blocked, say exactly why and stop.",
      "</autopilot-continue>",
    ].join("\n")
  }

  /**
   * Build a synthetic user message from raw text. It copies the agent/model/
   * tools of the previous user message so the next turn resolves the same way,
   * and marks the text part `synthetic` so the UI can tell it apart from a real
   * instruction. Shared by the autopilot continuation and the stop-hook
   * continuation (same re-entry mechanism, different instruction text).
   */
  export function buildMessage(input: {
    sessionID: SessionID
    text: string
    previous: Pick<MessageV2.User, "agent" | "model" | "tools">
    now?: number
  }): { info: MessageV2.User; part: MessageV2.TextPart } {
    const now = input.now ?? Date.now()
    const info: MessageV2.User = {
      id: MessageID.ascending(),
      sessionID: input.sessionID,
      role: "user",
      time: { created: now },
      agent: input.previous.agent,
      model: input.previous.model,
      tools: input.previous.tools,
    }
    const part: MessageV2.TextPart = {
      id: PartID.ascending(),
      sessionID: input.sessionID,
      messageID: info.id,
      type: "text",
      text: input.text,
      synthetic: true,
      time: { start: now, end: now },
    }
    return { info, part }
  }

  /**
   * Build the synthetic user message that restarts the loop for a goal.
   */
  export function buildContinuation(input: {
    sessionID: SessionID
    goal: Goal
    /** Measured repository state, rendered into the continuation (see continuationText). */
    evidence?: string
    previous: Pick<MessageV2.User, "agent" | "model" | "tools">
    /** Work in flight: the slot pool's active claims (see continuationText). */
    inProgress?: string[]
    /** Newly claimed this step: the only new work that may start. */
    claimed?: readonly string[]
    /** Add the strong stall nudge (see stallAction). */
    escalate?: boolean
    /**
     * Parallel width for a roadmap run. The harness passes the goal width
     * (DEFAULT_ROADMAP_PARALLEL for a new run); omitting it means sequential,
     * which is what a custom judged goal always is.
     */
    parallel?: number
    /** Pre-rendered isolated-worktree protocol (see isolationInstruction). */
    isolation?: string
    /** Pre-rendered whole-roadmap audit instruction (see auditInstruction). */
    audit?: string
    /** Pre-rendered repair routing for audit failures (see remediationInstruction). */
    remediation?: string
    /** Pre-rendered blocked-work routing (see blockedInstruction). */
    blocked?: string
    /** Items with the reviewer: unfinished work the continuation must name. */
    inReview?: readonly string[]
    /** Items whose subagent retry budget is spent: the run must not start new work. */
    stuckReviews?: readonly ExhaustedTask[]
    /** Whether the harness is blocking the next stage on the audit. */
    auditDue?: boolean
    /** A roadmap run: scope wall + resume-before-new-work (see scopeInstruction). */
    roadmap?: boolean
    /** Full scope+resume briefing only when needed (first turn / restore / ambiguous). */
    full?: boolean
    now?: number
  }): { info: MessageV2.User; part: MessageV2.TextPart } {
    return buildMessage({
      sessionID: input.sessionID,
      previous: input.previous,
      now: input.now,
      text: continuationText({
        condition: input.goal.condition,
        turn: input.goal.react,
        maxTurns: input.goal.maxTurns,
        evidence: input.evidence,
        inProgress: input.inProgress,
        claimed: input.claimed,
        escalate: input.escalate,
        parallel: input.parallel,
        isolation: input.isolation,
        audit: input.audit,
        remediation: input.remediation,
        blocked: input.blocked,
        inReview: input.inReview,
        stuckReviews: input.stuckReviews,
        auditDue: input.auditDue,
        roadmap: input.roadmap,
        full: input.full,
      }),
    })
  }
}
