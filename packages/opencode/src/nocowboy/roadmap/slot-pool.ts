//
// nocowboy_change — durable slot pool.
//
// A roadmap run used to be a sequence of waves: dispatch W items, wait for ALL
// of them to merge, audit, then dispatch the next W. A fast item therefore sat
// idle behind the slowest neighbour, and the run stopped on an audit that had
// nothing new to check. This module replaces the wave with a pool of W slots:
//
//   - an item holds one slot while it is in flight;
//   - the moment it is `merged` (or `blocked`/abandoned) the slot is released;
//   - a released slot is immediately filled with the next ready item in roadmap
//     order, whose `depends_on` are all satisfied;
//   - the pool is durable, so a restart adopts the work in flight instead of
//     claiming a second copy of it;
//   - when nothing is ready the pool drains, and only then does completion-audit run —
//     a merge never becomes `done` without it.
//
// The module is split the same way as `item-pipeline.ts`: `planSlots` is a pure
// transition (fake clock, no I/O) and the file store is a small wrapper around
// it. `Autopilot.poolBatch` composes the two with the batch selector, which
// stays the admission source — `Autopilot.batch` still decides WHICH items are
// ready; the pool only decides how many of them hold a slot right now.

import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import { normalizeStatus } from "./status"

const SLOT_POOL_VERSION = 1

/** Releases kept for diagnostics; the live state is only `claims`. */
export const SLOT_RELEASE_HISTORY = 200

/** Why a slot ended. `merged` still has to pass completion-audit to become `done`. */
type SlotOutcome =
  | "merged"
  | "done"
  | "blocked"
  | "abandoned"
  | "removed"
  | "cancelled"

interface SlotClaim {
  id: string
  /** ISO-8601, when the item entered the pool. */
  claimedAt: string
}

export interface SlotRelease {
  id: string
  /** ISO-8601, when the slot was released. */
  at: string
  outcome: SlotOutcome
  /** The exact reason (unmet dependencies, merge, abandonment…). */
  reason: string
}

/**
 * Resume barrier: the work a previous process left open when this run was
 * armed. While it holds ids the pool releases and adopts as usual but claims
 * nothing new — the harness contract "never start a new roadmap item while an
 * existing task branch/worktree exists" has to be enforced somewhere the model
 * cannot talk it out of (the 2026-11-13 PM4 run filled 5 inherited worktrees up
 * to width 8 because nothing gated the fill).
 *
 * The barrier is armed once per run and never extended by claims this run makes:
 * its ids shrink only when an inherited item leaves flight (merge, block, abort,
 * removal). An empty barrier is marked drained, and the pool fills normally.
 */
interface SlotBarrier {
  /** The run this barrier was armed for (the goal's arm time, as a string). */
  runId: string
  /** Inherited in-flight ids that must drain before any new claim. */
  ids: string[]
  /** ISO-8601, set once the last inherited id leaves flight. */
  drainedAt?: string
  /**
   * The persisted barrier could not be parsed. It blocks every new claim and is
   * never drained by a step: only a delivery re-arms it. Fail-closed, because a
   * corrupt record must not silently turn a gated run into an ungated one.
   */
  unknown?: true
}

export interface SlotPoolState {
  version: number
  /** The concurrency cap the run was armed with. */
  width: number
  /** Active claims, one per id, sorted in roadmap order. */
  claims: SlotClaim[]
  /** Recent releases, oldest first. Bounded by SLOT_RELEASE_HISTORY. */
  releases: SlotRelease[]
  /**
   * Resume barrier of the armed run. Absent in a pool written before the
   * barrier existed and in a run armed with no inherited work; both mean "no
   * barrier", not "fill blocked forever".
   */
  barrier?: SlotBarrier
  updatedAt: string
}

interface SlotPlanInput {
  state: SlotPoolState
  /** Every feature id in roadmap order — the deterministic claim order. */
  order: readonly string[]
  /**
   * The feature ids that still exist in the roadmap. A claim outside this set
   * belongs to an item a human removed; it is released instead of holding a
   * slot forever. Omitted when the caller cannot classify the full roadmap.
   */
  known?: readonly string[]
  /**
   * The admission source: ready items in roadmap order (the output of
   * `Autopilot.batch`). Only these may be claimed.
   */
  admission: readonly string[]
  /** The roadmap status of the ids the pool needs to classify. */
  statuses: Readonly<Record<string, string | undefined>>
  /** Declared `depends_on` per id; enforced defensively when `satisfied` is set. */
  deps?: Readonly<Record<string, readonly string[]>>
  /** Ids a dependency is satisfied for: done plus audited merged. */
  satisfied?: readonly string[]
  /** Items with durable in-flight work (an `in_progress` row or an open worktree). */
  inFlight?: readonly string[]
  /** Exact release reason per blocked/abandoned id; the status is the fallback. */
  reasons?: Readonly<Record<string, string>>
  /** Concurrency cap for this step; defaults to the state's persisted width. */
  width?: number
  /** Fill free slots. `false` records releases and claims nothing (audit gate). */
  fill?: boolean
  /**
   * Whether `inFlight` is the complete work evidence. When the caller knows every
   * open task worktree, a claim for an item with no worktree and no
   * in_progress/in_review row is a claim that never became work (the turn died
   * before dispatching, or the worktree was discarded). It is released and, if
   * still admissible, re-claimed in the same step — a fresh claim the harness
   * will actually provision a worktree for.
   */
  reconcileClaims?: boolean
  /** Injected clock (ISO-8601). */
  now: string
}

interface SlotPlan {
  state: SlotPoolState
  /** Claims added by this step, in roadmap order. */
  claimed: string[]
  /** Claims ended by this step, in roadmap order. */
  released: SlotRelease[]
  /** Every active claim after the step, in roadmap order. */
  active: string[]
  /** Slots still free after the step. */
  free: number
}

/** Statuses that end an item's slot. `merged` is not done: completion-audit decides that. */
const OUTCOMES: ReadonlyMap<string, SlotOutcome> = new Map([
  ["merged", "merged"],
  ["done", "done"],
  ["blocked", "blocked"],
  ["abandoned", "abandoned"],
  ["removed", "removed"],
  ["cancelled", "cancelled"],
])

function outcomeOf(status: string | undefined): SlotOutcome | undefined {
  const normalized = normalizeStatus(status)
  if (!normalized) return undefined
  return OUTCOMES.get(normalized)
}

function clampWidth(value: number): number {
  const width = Number.isFinite(value) ? Math.floor(value) : 1
  return width >= 1 ? width : 1
}

/** Roadmap-order comparator; unknown ids follow the known ones by id. */
function comparator(
  order: readonly string[],
): (a: string, b: string) => number {
  const rank = new Map<string, number>()
  order.forEach((id, index) => {
    if (!rank.has(id)) rank.set(id, index)
  })
  return (a, b) => {
    const left = rank.get(a) ?? Number.MAX_SAFE_INTEGER
    const right = rank.get(b) ?? Number.MAX_SAFE_INTEGER
    if (left !== right) return left - right
    return a < b ? -1 : a > b ? 1 : 0
  }
}

function releaseReason(
  outcome: SlotOutcome,
  id: string,
  reasons: Readonly<Record<string, string>>,
): string {
  const given = reasons[id]?.trim()
  if (given) return given
  switch (outcome) {
    case "merged":
      return "merged into the trunk — the slot is free for the next ready item"
    case "done":
      return "done"
    case "blocked":
      return "blocked without a recorded reason"
    case "abandoned":
      return "abandoned"
    case "removed":
      return "removed from the plan"
    case "cancelled":
      return "cancelled"
  }
}

export function emptySlotPool(width: number, at: string): SlotPoolState {
  return {
    version: SLOT_POOL_VERSION,
    width: clampWidth(width),
    claims: [],
    releases: [],
    updatedAt: at,
  }
}

/**
 * The deterministic slot transition. Pure: it reads the previous state and the
 * facts, never the filesystem, so the whole pool lifecycle (release, refill,
 * restart adoption) is testable with a fake clock.
 *
 * Order of operations matters:
 *   1. release every claim whose item reached a terminal/merged status;
 *   2. release every claim with no work evidence when the complete worktree set
 *      is known (a claim that never became work holds no slot);
 *   3. adopt durable in-flight work so a restart never claims it twice;
 *   4. shrink the resume barrier and drain it when its last id leaves flight;
 *   5. fill the remaining free slots from the admission source, in roadmap
 *      order, never exceeding the width — and never while the barrier is open.
 */
export function planSlots(input: SlotPlanInput): SlotPlan {
  const width = clampWidth(input.width ?? input.state.width)
  const compare = comparator(input.order)
  const reasons = input.reasons ?? {}

  // One claim per id is the pool's core invariant; a duplicated entry in a
  // corrupted state is collapsed instead of counting twice against the width.
  const claims = new Map<string, SlotClaim>()
  for (const claim of input.state.claims) {
    if (!claims.has(claim.id)) claims.set(claim.id, claim)
  }

  const known = input.known ? new Set(input.known) : undefined
  const released: SlotRelease[] = []
  for (const id of [...claims.keys()]) {
    if (known && !known.has(id)) {
      claims.delete(id)
      released.push({
        id,
        at: input.now,
        outcome: "removed",
        reason: "removed from the roadmap — the slot is free",
      })
      continue
    }
    const outcome = outcomeOf(input.statuses[id])
    if (!outcome) continue
    claims.delete(id)
    released.push({
      id,
      at: input.now,
      outcome,
      reason: releaseReason(outcome, id, reasons),
    })
  }
  released.sort((a, b) => compare(a.id, b.id))

  // A claim with no work evidence is not work in flight. With the complete
  // worktree set known, release it so it cannot hold a slot forever (PM4 kept
  // two claims for aborted worktrees hours after they were gone). If the item is
  // still admissible the fill below re-claims it, and the harness provisions a
  // worktree for it this turn.
  if (input.reconcileClaims) {
    const evidence = new Set(input.inFlight ?? [])
    for (const id of [...claims.keys()]) {
      if (evidence.has(id)) continue
      claims.delete(id)
      released.push({
        id,
        at: input.now,
        outcome: "abandoned",
        reason:
          "the claim never became work: no task worktree and no in_progress/in_review row — the slot is free",
      })
    }
    released.sort((a, b) => compare(a.id, b.id))
  }

  // Restart adoption: a worktree or an `in_progress` row is work already in
  // flight, even when the pool file does not name it (the process died before
  // the claim was persisted). Adopting it is the opposite of a duplicate claim.
  for (const id of input.inFlight ?? []) {
    if (claims.has(id)) continue
    if (outcomeOf(input.statuses[id])) continue
    // An id the roadmap cannot classify is not adopted: a stale worktree for a
    // removed ticket must not hold a slot forever.
    if (normalizeStatus(input.statuses[id]) === undefined) continue
    claims.set(id, { id, claimedAt: input.now })
  }

  // Resume barrier: work inherited from the interrupted process must be
  // finished before this run may claim anything new. An id that left flight
  // (merged/blocked/aborted/removed) leaves the barrier; when the last one is
  // gone the barrier is drained and the pool fills normally again.
  let barrier = input.state.barrier
  // An unreadable barrier is open until a delivery re-arms it: its id set is
  // unknown, so draining or pruning it would gate nothing.
  if (barrier && barrier.unknown !== true && barrier.drainedAt === undefined) {
    const ids = barrier.ids.filter((id) => claims.has(id))
    barrier =
      ids.length === 0
        ? { ...barrier, ids, drainedAt: input.now }
        : { ...barrier, ids }
  }
  const barrierOpen =
    barrier !== undefined && (barrier.unknown === true || barrier.drainedAt === undefined)

  const claimed: string[] = []
  if (input.fill !== false && !barrierOpen) {
    const satisfied = input.satisfied ? new Set(input.satisfied) : undefined
    for (const id of input.admission) {
      if (claims.size >= width) break
      if (claims.has(id)) continue
      if (outcomeOf(input.statuses[id])) continue
      // Defense in depth: the batch selector already filters on readiness, and
      // the pool re-checks it so a selector regression can never violate
      // depends_on at the one place that actually grants a slot.
      const deps = input.deps?.[id] ?? []
      if (satisfied && deps.some((dep) => !satisfied.has(dep))) continue
      claims.set(id, { id, claimedAt: input.now })
      claimed.push(id)
    }
    claimed.sort(compare)
  }

  const active = [...claims.values()]
    .sort((a, b) => compare(a.id, b.id))
    .map((claim) => claim.id)
  const history = [...input.state.releases, ...released].slice(
    -SLOT_RELEASE_HISTORY,
  )
  return {
    state: {
      version: SLOT_POOL_VERSION,
      width,
      claims: active.map(
        (id) => claims.get(id) ?? { id, claimedAt: input.now },
      ),
      releases: history,
      ...(barrier ? { barrier } : {}),
      updatedAt: input.now,
    },
    claimed,
    released,
    active,
    free: Math.max(0, width - active.length),
  }
}

// ── Durable state ─────────────────────────────────────────────────────────

/** Same directory as the per-item pipeline state: derived run state, not the trunk. */
export function slotPoolPath(root: string): string {
  return path.join(
    root,
    ".nocowboy",
    "worktrees",
    ".sessions",
    "slot-pool.json",
  )
}

function isOutcome(value: unknown): value is SlotOutcome {
  return typeof value === "string" && OUTCOMES.has(value)
}

/**
 * The barrier is optional: a pool written before it existed has none, which
 * means "no run is gated". A barrier that is present but malformed becomes the
 * fail-closed marker (`unknown: true`): claims are kept, no new claim is made,
 * and only a delivery re-arms it — a corrupt record never silently removes the
 * gate.
 */
function parseBarrier(raw: unknown): SlotBarrier | undefined {
  if (raw === undefined) return undefined
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  // The fail-closed marker this module writes when a barrier is unreadable. It
  // must round-trip, or every step would discard the pool again.
  if (record.unknown === true) {
    return {
      runId: typeof record.runId === "string" ? record.runId : "",
      ids: [],
      unknown: true,
    }
  }
  if (typeof record.runId !== "string" || record.runId.length === 0) return undefined
  if (!Array.isArray(record.ids)) return undefined
  const ids: string[] = []
  for (const value of record.ids) {
    if (typeof value !== "string") return undefined
    if (!ids.includes(value)) ids.push(value)
  }
  if (record.drainedAt !== undefined && typeof record.drainedAt !== "string") return undefined
  return {
    runId: record.runId,
    ids,
    ...(typeof record.drainedAt === "string" ? { drainedAt: record.drainedAt } : {}),
  }
}

function parseState(raw: unknown): SlotPoolState | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  if (record.version !== SLOT_POOL_VERSION) return undefined
  if (
    typeof record.width !== "number" ||
    !Number.isInteger(record.width) ||
    record.width < 1
  )
    return undefined
  if (typeof record.updatedAt !== "string") return undefined
  if (!Array.isArray(record.claims)) return undefined
  const claims: SlotClaim[] = []
  const seen = new Set<string>()
  for (const entry of record.claims) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      return undefined
    const claim = entry as Record<string, unknown>
    const id = typeof claim.id === "string" ? claim.id : undefined
    const claimedAt =
      typeof claim.claimedAt === "string" ? claim.claimedAt : undefined
    if (!id || !claimedAt || seen.has(id)) return undefined
    seen.add(id)
    claims.push({ id, claimedAt })
  }
  if (!Array.isArray(record.releases)) return undefined
  const releases: SlotRelease[] = []
  for (const entry of record.releases) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      return undefined
    const release = entry as Record<string, unknown>
    const id = typeof release.id === "string" ? release.id : undefined
    const at = typeof release.at === "string" ? release.at : undefined
    const reason =
      typeof release.reason === "string" ? release.reason : undefined
    if (!id || !at || !reason || !isOutcome(release.outcome)) return undefined
    releases.push({ id, at, outcome: release.outcome, reason })
  }
  const parsedBarrier = parseBarrier(record.barrier)
  // A barrier that is present but unreadable is not "no record": dropping the
  // state here would let the next step fill with no gate (the exactly wrong
  // failure). Keep the claims and gate the run until a delivery re-arms it.
  const barrier =
    parsedBarrier ??
    (record.barrier !== undefined ? { runId: "", ids: [], unknown: true as const } : undefined)
  return {
    version: SLOT_POOL_VERSION,
    width: record.width,
    claims,
    releases: releases.slice(-SLOT_RELEASE_HISTORY),
    ...(barrier ? { barrier } : {}),
    updatedAt: record.updatedAt,
  }
}

/** The durable pool of this project, or undefined when it never ran. */
export function readSlotPool(root: string): SlotPoolState | undefined {
  try {
    return parseState(JSON.parse(readFileSync(slotPoolPath(root), "utf8")))
  } catch {
    // A missing or torn file is "no record": the next step adopts the work in
    // flight from the roadmap and the worktrees instead.
    return undefined
  }
}

/** Write the pool atomically; a crash never leaves a torn JSON file. */
export function writeSlotPool(root: string, state: SlotPoolState): void {
  try {
    const file = slotPoolPath(root)
    mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, `${JSON.stringify(state)}\n`, "utf8")
    renameSync(tmp, file)
  } catch {
    // Best effort, like the item pipeline: run state is a derived cache. A lost
    // write is recovered from the roadmap and the worktrees on the next step.
  }
}

export function clearSlotPool(root: string): void {
  try {
    rmSync(slotPoolPath(root), { force: true })
  } catch {
    // Already gone.
  }
}

/**
 * Release ONE item's claim the moment it transitions to `merged`, without
 * waiting for the next turn-boundary pool step.
 *
 * The pool used to free a merged slot only inside `planSlots`, and the step runs
 * once per turn boundary. A merge that happened mid-turn therefore kept its
 * claim until the next global step: a full pool (7 live workers + 1 dead claim)
 * could not fill the slot the merge had just freed.
 *
 * Idempotent by construction: no claim for `id` (never claimed, already
 * released, or a different id) is a no-op that touches nothing, so a repeated
 * call never duplicates release history. The release is recorded as `merged` —
 * completion-audit still owns the promotion to `done`.
 *
 * Returns true only when a claim was actually removed.
 */
export function releaseClaim(input: {
  root: string
  id: string
  /** Release reason; the default reason for the outcome when omitted or blank. */
  reason?: string
  /**
   * Why the claim ended. Defaults to `merged`: the merge paths release the slot
   * without spelling it out. An aborted item passes `abandoned` so the history
   * does not claim a merge that never happened.
   */
  outcome?: SlotOutcome
  /** Injected clock (ISO-8601). */
  now?: string
}): boolean {
  const id = input.id.trim()
  if (!id) return false
  const previous = readSlotPool(input.root)
  // No pool file and no claim are the same answer: nothing to release. A pool
  // is never created just to record that an id was not in it.
  if (!previous || !previous.claims.some((claim) => claim.id === id)) return false
  const now = input.now ?? new Date().toISOString()
  const given = input.reason?.trim()
  const outcome = input.outcome ?? "merged"
  writeSlotPool(input.root, {
    ...previous,
    claims: previous.claims.filter((claim) => claim.id !== id),
    releases: [
      ...previous.releases,
      {
        id,
        at: now,
        outcome,
        reason: given ? given : releaseReason(outcome, id, {}),
      },
    ].slice(-SLOT_RELEASE_HISTORY),
    updatedAt: now,
  })
  return true
}

/**
 * Arm the resume barrier for a run: the inherited in-flight ids that must
 * finish before this run claims anything new.
 *
 * Idempotent per `runId`: re-delivering the same run (a transfer, a resume)
 * keeps the barrier it was armed with, and the run's own claims never enter it.
 * A run armed with no inherited work is drained at once, so a run that starts on
 * a clean roadmap fills to width immediately.
 */
export function armSlotBarrier(input: {
  root: string
  /** The run identity — the goal's arm time, so a new run re-arms. */
  runId: string
  /** Inherited ids: open task worktrees plus roadmap in_progress/in_review rows. */
  ids: readonly string[]
  /** Used only when the project has no pool file yet. */
  width?: number
  now: string
}): SlotBarrier {
  const previous = readSlotPool(input.root)
  // A readable barrier of this run is kept; an unreadable one never is — its
  // runId is not trustworthy, and keeping it would block the run forever.
  if (previous?.barrier && previous.barrier.unknown !== true && previous.barrier.runId === input.runId)
    return previous.barrier
  const state = previous ?? emptySlotPool(input.width ?? 1, input.now)
  const ids: string[] = []
  for (const raw of input.ids) {
    const id = raw.trim()
    if (id && !ids.includes(id)) ids.push(id)
  }
  const barrier: SlotBarrier =
    ids.length === 0
      ? { runId: input.runId, ids, drainedAt: input.now }
      : { runId: input.runId, ids }
  writeSlotPool(input.root, { ...state, barrier, updatedAt: input.now })
  return barrier
}

/**
 * Read the durable pool, apply one transition and persist it. The step is the
 * only writer, so two turns of one conductor cannot interleave claims.
 */
export function stepSlots(
  input: { root: string } & Omit<SlotPlanInput, "state">,
): SlotPlan {
  const { root, ...rest } = input
  const previous = readSlotPool(root)
  const state = previous ?? emptySlotPool(rest.width ?? 1, rest.now)
  const plan = planSlots({ ...rest, state })
  writeSlotPool(root, plan.state)
  return plan
}
