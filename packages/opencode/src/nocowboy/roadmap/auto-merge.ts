//
// nocowboy_change — auto-merge on PASS.
//
// Before this module, an APPROVED reviewer verdict was only a marker: the
// conductor had to spend a model turn on `worktree(action="approve")`, and the
// harness merged at the NEXT turn boundary. In a batch of four that is four
// turns of pure waiting after every review had already passed.
//
// Now the verdict itself is the trigger: `applyVerdict` runs in the same tool
// call that writes it, so no model turn separates review from merge. The queue
// is durable (JSON under `.nocowboy/worktrees/.sessions/`) and has two locks:
// STATE makes "read/modify/write the queue" atomic across processes; DRAIN makes
// merges strictly serial — the holder drains head-first, the rest wait and find
// it drained. Two items never merge at once, and merge order is queue order.
//
// Every drain result is written as a durable event. The conductor's turn
// boundary consumes the events: a successful merge only bumps the goal counter
// (its report line is the verdict tool's own output), while a conflict, an
// audit failure, a blocked item or a REJECTED/stale verdict becomes a message
// the conductor has to act on.
//
// The drain is the DEFAULT merge path after approvals accumulate: it takes
// EVERY pending item, orders the batch by roadmap order and merges it with ONE
// `finishQueue` call. That call builds the rebase stack, verifies it once with
// the items' own verify directives (a prefix-bisected red stack isolates the
// culprit as `FAIL <id>`), and only then merges the green prefix. Completion audit runs
// after the drain, over every merge it landed.
//
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { readFeatureStatus, readRoadmapMerged } from "./archive"
import { runIfDue } from "./audit"
import { normalizeID } from "./id"
import { MERGED_STATUS } from "./status"
import { recordMergeFailures } from "./merge-failure"
import { GoalService } from "@/nocowboy/session/goal"
import { releaseClaim } from "./slot-pool"
import { clearApproval } from "./worker-session"
import { currentReview, finishQueue, worktreePath } from "./task-worktree"
import { callTool } from "@/nocowboy/nutausik-client"
import * as Log from "@nocowboy/core/util/log"
import type { RoadmapMetadataConfig } from "./metadata"
import type { BatchReviewGate } from "@/nocowboy/audit/batch-review/production"
import type { WorktreeProgress } from "./worktree-runner"

/** The directory the harness owns for worktree state; git-excluded. */
const STATE_DIR = path.join(".nocowboy", "worktrees", ".sessions")
const QUEUE_FILE = "merge-queue.json"
const EVENTS_FILE = "merge-events.json"
/** Durable fingerprint of the previous stop: the same blocker twice is a loop. */
const STREAK_FILE = "merge-stop-streak.json"
const STATE_LOCK = "merge-queue-state.lock"
/** Durable record of verify-stop escalations already filed (id + error hash). */
const ESCALATED_FILE = "merge-escalated.json"
const log = Log.create({ service: "roadmap.auto-merge" })
const DRAIN_LOCK = "merge-queue-drain.lock"

/** The longest a caller waits for the queue to become free before giving up. */
export const DEFAULT_DRAIN_WAIT_MS = 30 * 60_000
/** A state-lock critical section is milliseconds; waiting minutes means a leak. */
const DEFAULT_STATE_WAIT_MS = 30_000
/** A lock older than this whose owner cannot be proven alive is stolen. */
const STALE_LOCK_MS = 2 * 60 * 60_000
const LOCK_POLL_MS = 100
const STATE_POLL_MS = 20

const TERMINAL = new Set([MERGED_STATUS, "done"])

export type MergeStopReason = "conflict" | "audit" | "verify" | "drift" | "blocked"

export type MergeEvent =
  | { kind: "merged"; ids: string[]; at: string }
  | { kind: "stale"; id: string; error: string; at: string }
  | { kind: "rejected"; id: string; findings: string[]; error: string; at: string }
  /** The stack verifier isolated this item; `report` is its `FAIL <id>` block. */
  | { kind: "verify-failed"; id: string; output: string; report: string; at: string }
  /** Completion audit ran after the queue drained, over every merge it landed. */
  | { kind: "audit"; text: string; at: string }
  | {
      kind: "stopped"
      id: string
      reason: MergeStopReason
      error: string
      conflicts: string[]
      /**
       * The same blocker was already reported for this item by the previous
       * attempt. Retrying the merge cannot help — the conductor escalates.
       */
      repeat?: boolean
      at: string
    }

export type AutoMergeOutcome = "merged" | "queued" | "rejected" | "stale" | "stopped" | "failed" | "unknown"

export interface AutoMergeResult {
  ok: boolean
  /** What happened to THIS item (the drain may have merged others too). */
  outcome: AutoMergeOutcome
  /** Items merged by this drain, in merge order. */
  merged: string[]
  /** Trunk commit when this item merged. */
  sha?: string
  /** The gate error when the item was rejected or stopped. */
  error?: string
  conflicts?: string[]
  /** Set when the drain stopped on this item. */
  reason?: MergeStopReason
  /** The same blocker as the previous attempt: escalate instead of retrying. */
  repeat?: boolean
  /** The completion-audit verdict when the drain that merged this item was drained. */
  audit?: string
}

/** An item the stack verifier isolated, with the verifier's own proof. */
export interface DrainFailure {
  id: string
  output: string
  report: string
}

/** The completion-audit runner; injectable so a drain can be tested without a full audit. */
export type DrainAuditRunner = (input: {
  root: string
  sessionID: string
}) => Promise<{ ran: boolean; pending: boolean; text: string }>

export interface DrainResult {
  ok: boolean
  merged: string[]
  /** Items the stack verifier isolated as failing (`FAIL <id>` with proof). */
  failed: DrainFailure[]
  sha?: string
  stopped?: Extract<MergeEvent, { kind: "stopped" }>
  /** Stale/rejected items dropped from the queue without touching the trunk. */
  rejected: Extract<MergeEvent, { kind: "stale" | "rejected" }>[]
  /** The completion-audit verdict, when the drain ended with an audit that was due. */
  audit?: string
  /** True when another drain owns the lock past the wait budget. */
  busy?: boolean
  error?: string
}

interface LockOwner {
  pid: number
  host: string
  at: number
}

interface QueueFile {
  version: 1
  pending: string[]
}

function stateDir(root: string): string {
  return path.join(root, STATE_DIR)
}

function queuePath(root: string): string {
  return path.join(stateDir(root), QUEUE_FILE)
}

function eventsPath(root: string): string {
  return path.join(stateDir(root), EVENTS_FILE)
}

function streakPath(root: string): string {
  return path.join(stateDir(root), STREAK_FILE)
}

interface StopStreak {
  id: string
  reason: MergeStopReason
  key: string
  count: number
  at: string
}

/**
 * Small durable fingerprint of a stop. The raw error can carry verifier output,
 * so only its hash is persisted; the streak must survive the event file being
 * consumed by the conductor's turn boundary.
 */
function stopKey(stopped: Extract<MergeEvent, { kind: "stopped" }>): string {
  return `${stopped.id}|${stopped.reason}|${Bun.hash(stopped.error).toString(16)}`
}

/** Record a stop; `repeat` is true when it repeats the previous stop of the same shape. */
function noteStop(
  root: string,
  stopped: Extract<MergeEvent, { kind: "stopped" }>,
): { repeat: boolean; count: number } {
  const locked = withStateLock(root, () => {
    const key = stopKey(stopped)
    const previous = readJSON<StopStreak>(streakPath(root))
    const count = previous && previous.key === key ? previous.count + 1 : 1
    writeJSON(streakPath(root), { id: stopped.id, reason: stopped.reason, key, count, at: stopped.at } satisfies StopStreak)
    return { repeat: count >= 2, count }
  })
  return locked.ok ? locked.value : { repeat: false, count: 0 }
}

function escalatedPath(root: string): string {
  return path.join(stateDir(root), ESCALATED_FILE)
}

/**
 * File ONE escalation for a verify-refused merge (ADR-025).
 *
 * A missing `verify` directive is a deterministic human blocker: a merge retry
 * cannot author the proof. The harness therefore escalates on the first stop and
 * stops retrying instead of burning a slot on the same refusal (PM4 refused
 * `ops-03` four times). Idempotent per (item, error): the key is persisted before
 * the call, so a dead memory daemon cannot turn "escalate once" into every pass.
 */
export function escalateMergeStop(
  root: string,
  sessionID: string | undefined,
  stopped: Extract<MergeEvent, { kind: "stopped" }>,
  /** Test seam: the escalation transport. Defaults to the NUTAUSIK tool. */
  file: typeof callTool = callTool,
  /** Explicit reason text: a spent verify budget is not a missing directive. */
  text?: string,
): boolean {
  if (!deterministicStop(stopped.reason)) return false
  const key = `${stopped.id}|${Bun.hash(stopped.error).toString(16)}`
  const fresh = withStateLock(root, () => {
    const seen = readJSON<string[]>(escalatedPath(root)) ?? []
    if (seen.includes(key)) return false
    writeJSON(escalatedPath(root), [...seen, key].slice(-200))
    return true
  })
  if (!fresh.ok || !fresh.value) return false
  const reason =
    text ??
    (stopped.reason === "drift"
      ? [
          `Merge refused "${stopped.id}": the trunk drifted outside the roadmap metadata.`,
          stopped.error,
          "This blocker lives in the TRUNK, not in the item's code — a merge retry drifts again.",
          "Cure: restore the stage anchor, or move the foreign commits to their own branch. Do not reset the worktree; the review verdict is still valid.",
        ].join("\n")
      : [
          `Merge refused "${stopped.id}": its roadmap feature has no runnable verify directive.`,
          stopped.error,
          "The harness stopped retrying — a merge retry cannot author the proof.",
          "Cure: author the proof in the backlog ticket and run `nocowboy roadmap backfill-verify`, or add a runnable \"verify\" to docs/roadmap.json, then re-review the item.",
        ].join("\n"))
  file("nutausik_escalate", { severity: "P1", agent: "harness", reason }, { projectDir: root, sessionID })
    .then((result) => {
      if (!result.ok) log.warn("failed to record verify-stop escalation", { code: result.error.code })
    })
    .catch((error) => log.warn("verify-stop escalation rejected", { error: String(error) }))
  return true
}

/**
 * A deterministic stop is one whose cause is in the roadmap data or the trunk
 * state, so a merge retry cannot fix it: `verify` (the feature has no proof) and
 * `drift` (the trunk moved outside the metadata contract). Item-code-remediable
 * reasons (conflict, audit) and the ambiguous `blocked` stay non-deterministic
 * and keep the second-stop signal plus the remediation ladder (ADR-024).
 */
export function deterministicStop(reason: MergeStopReason): boolean {
  return reason === "verify" || reason === "drift"
}

/**
 * Whether a stop must be treated as a repeat: a deterministic stop repeats from
 * the FIRST attempt; for every other reason the second identical stop is the
 * loop signal.
 */
export function stopRepeats(reason: MergeStopReason, repeated: boolean): boolean {
  return deterministicStop(reason) || repeated
}

/** A merge (or a different next state) ends the streak. */
function clearStopStreak(root: string): void {
  withStateLock(root, () => {
    rmSync(streakPath(root), { force: true })
    return true
  })
}

function readJSON<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T
  } catch {
    return undefined
  }
}

/**
 * Write a small state file atomically: a concurrent reader sees either the old
 * or the new content, never a half-written JSON document.
 */
function writeJSON(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, `${JSON.stringify(value)}\n`, "utf8")
  renameSync(tmp, file)
}

const sleepCell = new Int32Array(new SharedArrayBuffer(4))

function sleepSync(ms: number): void {
  Atomics.wait(sleepCell, 0, 0, ms)
}

/** Async poll delay; the timer is cleared as soon as it fires. */
function pollDelay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      clearTimeout(timer)
      resolve()
    }, ms)
  })
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Take a mkdir-based lock. A lock whose owner is provably dead (same host, no
 * such pid) or whose owner record is older than the safety TTL is a crash
 * remnant and is stolen; anything else is a live critical section.
 */
function acquireLock(directory: string, staleMs: number): boolean {
  try {
    mkdirSync(path.dirname(directory), { recursive: true })
    mkdirSync(directory)
    writeJSON(path.join(directory, "owner.json"), { pid: process.pid, host: os.hostname(), at: Date.now() })
    return true
  } catch (error: any) {
    if (error?.code !== "EEXIST") throw error
  }

  const now = Date.now()
  const owner = readJSON<LockOwner>(path.join(directory, "owner.json"))
  const expired = Boolean(owner && typeof owner.at === "number" && now - owner.at > staleMs)
  const alive = owner
    ? !expired && (owner.host !== os.hostname() || (typeof owner.pid === "number" && pidAlive(owner.pid)))
    : (() => {
        try {
          return now - statSync(directory).mtimeMs < staleMs
        } catch {
          return false
        }
      })()
  if (alive) return false

  rmSync(directory, { recursive: true, force: true })
  try {
    mkdirSync(directory)
    writeJSON(path.join(directory, "owner.json"), { pid: process.pid, host: os.hostname(), at: Date.now() })
    return true
  } catch {
    return false
  }
}

function releaseLock(directory: string): void {
  rmSync(directory, { recursive: true, force: true })
}

function withStateLock<T>(
  root: string,
  fn: () => T,
  waitMs = DEFAULT_STATE_WAIT_MS,
): { ok: true; value: T } | { ok: false; error: string } {
  const lock = path.join(stateDir(root), STATE_LOCK)
  const start = Date.now()
  while (!acquireLock(lock, STALE_LOCK_MS)) {
    if (Date.now() - start >= waitMs) return { ok: false, error: "the merge-queue state lock is held by another process" }
    sleepSync(STATE_POLL_MS)
  }
  try {
    return { ok: true, value: fn() }
  } finally {
    releaseLock(lock)
  }
}

/** Pending item ids in queue order. A corrupt file reads as empty (crash-safe). */
export function readPending(root: string): string[] {
  const file = readJSON<QueueFile>(queuePath(root))
  if (!file || !Array.isArray(file.pending)) return []
  return file.pending.filter((id): id is string => typeof id === "string" && id.length > 0)
}

function writePending(root: string, pending: string[]): void {
  writeJSON(queuePath(root), { version: 1, pending } satisfies QueueFile)
}

/** Append an approved item to the global queue (idempotent, queue order). */
export function enqueuePending(
  root: string,
  id: string,
): { ok: true; pending: string[]; added: boolean } | { ok: false; error: string } {
  const locked = withStateLock(root, () => {
    const pending = readPending(root)
    if (pending.includes(id)) return { pending, added: false }
    const next = [...pending, id]
    writePending(root, next)
    return { pending: next, added: true }
  })
  if (!locked.ok) return locked
  return { ok: true, ...locked.value }
}

/** Remove items from the queue in one state-locked write. */
function removePendingMany(root: string, ids: readonly string[]): void {
  if (ids.length === 0) return
  const drop = new Set(ids)
  withStateLock(root, () => {
    const pending = readPending(root)
    const next = pending.filter((entry) => !drop.has(entry))
    if (next.length !== pending.length) writePending(root, next)
  })
}

/** Remove one item from the queue (used by REJECTED and a stopped merge). */
export function removePending(root: string, id: string): void {
  removePendingMany(root, [id])
}

/**
 * The batch order of the queue: roadmap order, queue order only for ids the
 * roadmap does not know. Approval timing must not decide the rebase order —
 * two runs of the same plan then merge the same stack in the same order, and
 * the verified stack is reproducible.
 */
function inRoadmapOrder(root: string, ids: string[]): string[] {
  const order = new Map<string, number>()
  const roadmap = readRoadmapMerged(root)
  for (const [index, feature] of (roadmap.data?.features ?? []).entries()) {
    if (typeof feature?.id === "string") order.set(feature.id, index)
  }
  return [...ids].sort(
    (left, right) => (order.get(left) ?? Number.MAX_SAFE_INTEGER) - (order.get(right) ?? Number.MAX_SAFE_INTEGER),
  )
}

function appendEvents(root: string, events: MergeEvent[]): void {
  if (events.length === 0) return
  withStateLock(root, () => {
    const existing = readJSON<MergeEvent[]>(eventsPath(root))
    const next = [...(Array.isArray(existing) ? existing : []), ...events]
    writeJSON(eventsPath(root), next)
  })
}

/**
 * Consume every durable event produced since the last conductor turn.
 * Read-and-clear under the state lock, so an event is delivered exactly once.
 */
export function takeMergeEvents(root: string): MergeEvent[] {
  const locked = withStateLock(root, () => {
    const existing = readJSON<MergeEvent[]>(eventsPath(root))
    if (!Array.isArray(existing) || existing.length === 0) return []
    rmSync(eventsPath(root), { force: true })
    return existing
  })
  return locked.ok ? locked.value : []
}

/** The trunk HEAD, used to report the commit a merge landed. */
function trunkHead(root: string): string | undefined {
  try {
    const result = Bun.spawnSync(["git", "rev-parse", "HEAD"], { killSignal: "SIGKILL", timeout: 60_000, cwd: root, stdout: "pipe", stderr: "pipe" })
    if (result.exitCode !== 0) return undefined
    return new TextDecoder().decode(result.stdout).trim() || undefined
  } catch {
    return undefined
  }
}

/** Classify a failed merge so the conductor gets the right instruction. */
export function mergeStopReason(error: string, conflicts: string[]): MergeStopReason {
  if (/trunk drift/i.test(error)) return "drift"
  if (conflicts.length > 0 || /\bconflict/i.test(error)) return "conflict"
  if (/audit/i.test(error)) return "audit"
  if (/verif|command .* (exited|failed)|test/i.test(error)) return "verify"
  return "blocked"
}

function ownOutcome(root: string, id: string, result: DrainResult): AutoMergeOutcome {
  if (result.merged.includes(id)) return "merged"
  if (result.stopped?.id === id) return "stopped"
  if (result.failed.some((failure) => failure.id === id)) return "failed"
  const rejected = result.rejected.find((event) => event.id === id)
  if (rejected) return rejected.kind === "stale" ? "stale" : "rejected"
  const status = readFeatureStatus(root, id)
  if (status && TERMINAL.has(status)) return "merged"
  if (result.busy) return "queued"
  return "unknown"
}

function resultOf(root: string, id: string, result: DrainResult): AutoMergeResult {
  const outcome = ownOutcome(root, id, result)
  const rejected = result.rejected.find((event) => event.id === id)
  const failure = result.failed.find((item) => item.id === id)
  return {
    ok: outcome === "merged" || outcome === "queued",
    outcome,
    merged: result.merged,
    ...(outcome === "merged" && result.sha ? { sha: result.sha } : {}),
    ...(rejected ? { error: rejected.error } : {}),
    ...(failure ? { error: failure.report } : {}),
    ...(result.stopped?.id === id
      ? {
          error: result.stopped.error,
          conflicts: result.stopped.conflicts,
          reason: result.stopped.reason,
          ...(result.stopped.repeat ? { repeat: true } : {}),
        }
      : {}),
    ...(result.busy && !rejected ? { error: "another merge owns the queue; the item stays queued" } : {}),
    ...(outcome === "merged" && result.audit ? { audit: result.audit } : {}),
  }
}

/** Completion audit after the drain: it covers every merge landed since the last audit. */
const defaultDrainAudit: DrainAuditRunner = async (input) =>
  runIfDue({ root: input.root, sessionID: input.sessionID, goal: GoalService.get(input.sessionID) })

function auditAfterDrain(
  root: string,
  sessionID: string,
  runner: DrainAuditRunner,
): Promise<{ ran: boolean; pending: boolean; text: string }> {
  return runner({ root, sessionID }).catch((error: any) => ({
    pending: false,
    ran: false,
    text: `COMPLETION AUDIT could not run after the merge queue drained: ${error?.message ?? String(error)}`,
  }))
}

/**
 * Drain the queue as ONE verified batch.
 *
 * The drain lock is taken for the WHOLE run, so a second caller waits instead
 * of merging concurrently — that wait is the serialisation, not a failure.
 *
 * The batch is every pending item, ordered by the roadmap (approval timing must
 * not decide the rebase order). `finishQueue` then verifies the rebase stack
 * once with the items' own verify directives: a green stack merges every branch
 * in order, a red one is prefix-bisected so the green prefix merges and the
 * culprit becomes `FAIL <id>` with the verifier output, and a conflict stops
 * the queue with every worktree and branch kept.
 *
 * Items stay in the durable queue while the batch runs: a crash mid-merge
 * cannot lose an approved item, and `reconcile` repairs a merge that landed
 * before its proof. They are removed once the batch reports their outcome.
 */
export async function drainPending(input: {
  root: string
  waitMs?: number
  /** The session whose completion-audit runs after the drain; absent = no audit. */
  sessionID?: string
  /** Test seam for the audit; production uses `runIfDue`. */
  audit?: DrainAuditRunner
  /**
   * `batch-review` seam, run inside the verified stack before the first merge:
   * production passes the project gate, tests keep the verifier as the contract.
   */
  batchReview?: BatchReviewGate
  /** The project's trunk metadata contract (ADR-018). */
  roadmap?: RoadmapMetadataConfig
  /** Progress of the verified stack; the turn boundary shows a long verifier instead of a frozen chat. */
  onProgress?: (event: WorktreeProgress) => void
}): Promise<DrainResult> {
  const root = input.root
  const lock = path.join(stateDir(root), DRAIN_LOCK)
  const waitMs = input.waitMs ?? DEFAULT_DRAIN_WAIT_MS
  const start = Date.now()
  while (!acquireLock(lock, STALE_LOCK_MS)) {
    if (Date.now() - start >= waitMs) {
      return { ok: false, merged: [], failed: [], rejected: [], busy: true, error: "another merge owns the queue" }
    }
    await pollDelay(LOCK_POLL_MS)
  }

  const merged: string[] = []
  const failed: DrainFailure[] = []
  const rejected: Extract<MergeEvent, { kind: "stale" | "rejected" }>[] = []
  let stopped: Extract<MergeEvent, { kind: "stopped" }> | undefined
  let sha: string | undefined
  let hardError: string | undefined
  const at = () => new Date().toISOString()

  const land = (ids: readonly string[]) => {
    if (ids.length === 0) return
    merged.push(...ids)
    for (const id of ids) {
      clearApproval(root, id)
      // The slot is free the instant the item is in the trunk, not at the next
      // turn boundary: a merge mid-turn must not keep a worker slot occupied.
      releaseClaim({ root, id })
    }
    removePendingMany(root, ids)
  }

  try {
    while (true) {
      const head = withStateLock(root, () => readPending(root))
      if (!head.ok) {
        hardError = head.error
        break
      }
      if (head.value.length === 0) break
      const batch = inRoadmapOrder(root, head.value)

      // Gate the whole batch before touching the trunk. A verdict that no
      // longer describes its worktree is rejected in place; an item that is
      // already terminal is simply dropped.
      const ready: string[] = []
      const drop: string[] = []
      for (const id of batch) {
        const status = readFeatureStatus(root, id)
        if (status && TERMINAL.has(status)) {
          drop.push(id)
          continue
        }
        const gate = currentReview(root, id)
        if (!gate.ok) {
          drop.push(id)
          rejected.push(
            /stale review/i.test(gate.error)
              ? { kind: "stale", id, error: gate.error, at: at() }
              : { kind: "rejected", id, findings: [], error: gate.error, at: at() },
          )
          continue
        }
        ready.push(id)
      }
      removePendingMany(root, drop)
      if (ready.length === 0) continue

      // One call, one stack, one verification: the default merge path.
      const result = await finishQueue({
        root,
        ids: ready,
        reanchor: true,
        ...(input.batchReview ? { batchReview: input.batchReview } : {}),
        ...(input.roadmap ? { roadmap: input.roadmap } : {}),
        ...(input.onProgress ? { onProgress: input.onProgress } : {}),
      })
      land(result.merged)
      if (result.merged.length > 0) clearStopStreak(root)

      // A blocking cross-item finding is remediation work, not a report: the
      // affected items lose their APPROVED verdict so their workers resume with
      // it. Items that landed in this drain are terminal and stay untouched.
      const review = result.batchReview
      if (review && review.consequence.reopen.length > 0) {
        for (const id of review.consequence.reopen) {
          if (result.merged.includes(id)) continue
          const findings = review.findings
            .filter((finding) => finding.blocking && finding.affectedItems.includes(id))
            .map((finding) => `${finding.path}:${finding.line} [${finding.severity}] ${finding.message}`)
          recordRejection({
            root,
            id,
            findings: findings.length > 0 ? findings : [review.reason],
            error: `batch-review BLOCKED the batch: ${review.reason}`,
          })
        }
      }
      if (result.merged.length > 0) sha = trunkHead(root) ?? sha

      const isolated = result.failed.map((item) => ({ id: item.id, output: item.output, report: item.report }))
      failed.push(...isolated)
      if (isolated.length > 0) {
        removePendingMany(root, isolated.map((item) => item.id))
        recordMergeFailures(root, isolated, at()) // durable: a restart names that item's worker
      }

      const interrupted = result.cancelled === true || result.timedOut === true
      const hardStop = result.error !== undefined || result.conflicts.length > 0 || interrupted
      if (!hardStop) continue

      const error = result.error ?? "the merge queue stopped"
      const conflicts = result.conflicts ?? []
      const isolatedIds = new Set(isolated.map((item) => item.id))
      // The item the queue stopped on: the first ready item that neither
      // merged nor was isolated by the verifier.
      const culprit = ready.find((id) => !result.merged.includes(id) && !isolatedIds.has(id)) ?? ready[0] ?? "queue"
      // A stop after progress names the item to fix, so it leaves the queue.
      // A batch-level refusal (unverifiable stack, touch map, wrong base) has
      // no culprit: every approved item stays queued and the error is reported.
      if (result.merged.length > 0 || isolated.length > 0 || conflicts.length > 0 || interrupted) {
        removePendingMany(root, [culprit])
      }
      stopped = {
        kind: "stopped",
        id: culprit,
        reason: mergeStopReason(error, conflicts),
        error,
        conflicts,
        at: at(),
      }
      const streak = noteStop(root, stopped)
      if (stopRepeats(stopped.reason, streak.repeat)) stopped = { ...stopped, repeat: true }
      // Deterministic: no retry can fix a missing proof, so surface it once and
      // let the conductor escalate instead of looping on the refusal.
      if (stopped.reason === "verify") escalateMergeStop(root, input.sessionID, stopped)
      break
    }
  } finally {
    releaseLock(lock)
  }

  const events: MergeEvent[] = []
  if (merged.length > 0) events.push({ kind: "merged", ids: merged, at: at() })
  for (const item of failed) events.push({ kind: "verify-failed", id: item.id, output: item.output, report: item.report, at: at() })
  events.push(...rejected)
  if (stopped) events.push(stopped)

  // Completion audit covers every merge this drain landed. It runs only when the
  // caller has a session (the harness path); a bare drain records nothing.
  let audit: string | undefined
  if (input.sessionID) {
    const outcome = await auditAfterDrain(root, input.sessionID, input.audit ?? defaultDrainAudit)
    if (outcome.text) {
      audit = outcome.text
      events.push({ kind: "audit", text: outcome.text, at: at() })
    }
  }

  appendEvents(root, events)

  return {
    ok: !stopped && rejected.length === 0 && failed.length === 0 && !hardError,
    merged,
    failed,
    ...(sha ? { sha } : {}),
    ...(stopped ? { stopped } : {}),
    rejected,
    ...(audit ? { audit } : {}),
    ...(stopped ? { error: stopped.error } : {}),
    ...(hardError ? { error: hardError } : {}),
  }
}

/**
 * APPROVED for the current tree ⇒ enqueue and merge, in one call.
 *
 * This is the function `review_verdict` calls: the verdict write and the merge
 * start happen inside the same tool call, so no model turn separates them.
 * A verdict that is not APPROVED for the current tree never enters the queue.
 */
export async function enqueueApproved(input: {
  root: string
  id: string
  waitMs?: number
  /** The session whose completion-audit runs after the drain. */
  sessionID?: string
  /** Test seam for the audit; production uses `runIfDue`. */
  audit?: DrainAuditRunner
  /** `batch-review` seam; production passes the project gate. */
  batchReview?: BatchReviewGate
  /** The project's trunk metadata contract (ADR-018). */
  roadmap?: RoadmapMetadataConfig
  /**
   * `false` ⇒ enqueue only, do not drain. ADR-027: inside a roadmap run the
   * reviewer's verdict must not own the merge — the drain runs at the harness
   * turn boundary, so cancelling the reviewer can never orphan a merge.
   */
  drain?: boolean
}): Promise<AutoMergeResult> {
  const id = normalizeID(input.id)
  if (!id) return { ok: false, outcome: "rejected", merged: [], error: `invalid feature id: ${JSON.stringify(input.id)}` }
  const status = readFeatureStatus(input.root, id)
  if (status && TERMINAL.has(status)) {
    // Already in the trunk: free a claim an older build may have left behind.
    releaseClaim({ root: input.root, id })
    return { ok: true, outcome: "merged", merged: [id] }
  }

  const gate = currentReview(input.root, id)
  if (!gate.ok) {
    const stale = /stale review/i.test(gate.error)
    appendEvents(input.root, [
      stale
        ? { kind: "stale", id, error: gate.error, at: new Date().toISOString() }
        : { kind: "rejected", id, findings: [], error: gate.error, at: new Date().toISOString() },
    ])
    return { ok: false, outcome: stale ? "stale" : "rejected", merged: [], error: gate.error }
  }

  const queued = enqueuePending(input.root, id)
  if (!queued.ok) return { ok: false, outcome: "unknown", merged: [], error: queued.error }

  // ADR-027: enqueue-only for a roadmap run's reviewer. The durable queue entry
  // is drained by the harness turn boundary (`session/prompt.ts`), which owns the
  // merge lock and cannot be interrupted by the subagent stall watchdog.
  if (input.drain === false) return { ok: true, outcome: "queued", merged: [] }

  const drained = await drainPending({
    root: input.root,
    ...(input.waitMs !== undefined ? { waitMs: input.waitMs } : {}),
    ...(input.sessionID ? { sessionID: input.sessionID } : {}),
    ...(input.audit ? { audit: input.audit } : {}),
    ...(input.batchReview ? { batchReview: input.batchReview } : {}),
    ...(input.roadmap ? { roadmap: input.roadmap } : {}),
  })
  return resultOf(input.root, id, drained)
}

/**
 * REJECTED ⇒ return the item to the same worker, never to the queue.
 *
 * The findings are durable, so the conductor can resume the same worker even
 * after a restart; the queue entry (if a crash stranded one) is removed.
 */
export function recordRejection(input: {
  root: string
  id: string
  findings: string[]
  error?: string
}): AutoMergeResult {
  const id = normalizeID(input.id)
  if (!id) return { ok: false, outcome: "rejected", merged: [], error: `invalid feature id: ${JSON.stringify(input.id)}` }
  removePending(input.root, id)
  clearApproval(input.root, id)
  appendEvents(input.root, [
    {
      kind: "rejected",
      id,
      findings: input.findings,
      error: input.error ?? "the reviewer rejected the item",
      at: new Date().toISOString(),
    },
  ])
  return { ok: true, outcome: "rejected", merged: [] }
}

/**
 * The single entry point `review_verdict` calls for BOTH verdicts.
 * Pure routing: APPROVED goes through the queue, REJECTED never does.
 */
export async function applyVerdict(input: {
  root: string
  id: string
  verdict: "APPROVED" | "REJECTED"
  findings?: string[]
  waitMs?: number
  /** The session whose completion-audit runs after the drain. */
  sessionID?: string
  /** Test seam for the audit; production uses `runIfDue`. */
  audit?: DrainAuditRunner
  /** `batch-review` seam; production passes the project gate. */
  batchReview?: BatchReviewGate
  /** The project's trunk metadata contract (ADR-018). */
  roadmap?: RoadmapMetadataConfig
  /** `false` ⇒ enqueue only (ADR-027): the harness turn boundary drains. */
  drain?: boolean
}): Promise<AutoMergeResult> {
  if (input.verdict === "REJECTED") {
    return recordRejection({ root: input.root, id: input.id, findings: input.findings ?? [] })
  }
  return enqueueApproved({
    root: input.root,
    id: input.id,
    ...(input.waitMs !== undefined ? { waitMs: input.waitMs } : {}),
    ...(input.sessionID ? { sessionID: input.sessionID } : {}),
    ...(input.audit ? { audit: input.audit } : {}),
    ...(input.batchReview ? { batchReview: input.batchReview } : {}),
    ...(input.roadmap ? { roadmap: input.roadmap } : {}),
    ...(input.drain === false ? { drain: false } : {}),
  })
}

/**
 * What the conductor sees at its turn boundary.
 *
 * A successful merge is a report line, not an event the model must act on: it
 * only bumps the goal's merged counter. Everything else becomes text the
 * conductor reads and acts on. `root` is needed only to name the worktree a
 * conflict has to be resolved in.
 */
export interface ConductorDigest {
  merged: string[]
  text: string
}

export function digestEvents(root: string, events: MergeEvent[]): ConductorDigest {
  const merged = events.filter((event) => event.kind === "merged").flatMap((event) => event.ids)
  const lines: string[] = []
  for (const event of events) {
    if (event.kind === "merged") continue
    if (event.kind === "audit") {
      lines.push(event.text)
      continue
    }
    if (event.kind === "verify-failed") {
      lines.push(
        `The merge queue isolated "${event.id}": the verified stack failed under its own verify directives, so it was not merged. The green branches before it are already in the trunk.`,
        event.report,
        `Fix "${event.id}" in its worktree, then review and approve it again.`,
      )
      continue
    }
    if (event.kind === "stale") {
      lines.push(
        `Auto-merge rejected "${event.id}": the verdict is stale (the tree changed after review). Nothing was merged.`,
        event.error,
        `Re-run the reviewer on the current tree of "${event.id}", then let its verdict enqueue the merge again.`,
      )
      continue
    }
    if (event.kind === "rejected") {
      lines.push(
        `The reviewer rejected "${event.id}"; nothing was queued or merged.`,
        ...(event.findings.length ? ["findings:", ...event.findings.map((finding) => `  - ${finding}`)] : []),
        `Resume the SAME worker for "${event.id}" with these findings, then review it again.`,
      )
      continue
    }
    if (event.reason === "conflict") {
      lines.push(
        `Auto-merge stopped on a conflict in "${event.id}"; the queue stopped and the worktree was kept.`,
        ...(event.conflicts.length ? [`conflicted files: ${event.conflicts.join(", ")}`] : []),
        event.error,
        `Resolve the conflict inside ${worktreePath(root, event.id)}, then review and approve it again.`,
      )
      continue
    }
    if (event.reason === "drift") {
      lines.push(
        `Auto-merge stopped on "${event.id}": the trunk drifted outside the roadmap metadata; nothing was merged and the worktree is untouched.`,
        event.error,
        "This blocker lives in the TRUNK, not in the worktree: do not edit or reset the worktree, and do NOT re-run the reviewer — the verdict is still valid.",
        "A retry cannot fix it (a deterministic stop). Fix the trunk (restore the stage anchor, or move the foreign commits to their own branch); the harness has escalated this once.",
      )
      continue
    }
    lines.push(
      `Auto-merge stopped on "${event.id}" (${event.reason}); the worktree was kept.`,
      event.error,
      event.reason === "audit"
        ? "Fix the audit finding before this item can merge."
        : event.reason === "verify"
          ? "Fix the failing verification before this item can merge."
          : "Resolve the blocker above inside the worktree, then review and approve the item again.",
      ...(event.repeat ? ["This is the SAME blocker as the previous attempt: a retry cannot fix it — escalate to the human."] : []),
    )
  }
  return { merged, text: lines.join("\n").trim() }
}
