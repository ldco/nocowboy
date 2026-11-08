//
// nocowboy_change — auto-merge on PASS.
//
// Before this module, an APPROVED reviewer verdict was only a marker: the
// conductor had to spend a model turn on `worktree(action="approve")`, and the
// harness merged at the NEXT turn boundary. In a batch of four that is four
// turns of pure waiting after every review had already passed.
//
// Now the verdict itself is the trigger. `review_verdict` calls `applyVerdict`
// in the same tool call that writes the verdict, so the merge starts with no
// model turn in between. The queue is durable (a JSON file under
// `.nocowboy/worktrees/.sessions/`) and guarded by two locks:
//
//  - the STATE lock makes "read/modify/write the queue file" atomic across
//    processes (two reviewers can finish at the same instant);
//  - the DRAIN lock makes merges strictly serial. Whoever holds it drains the
//    queue head-first; everybody else waits and then finds the queue already
//    drained. Two items never merge at the same time, and merge order is queue
//    order.
//
// Every drain result is written as a durable event. The conductor's turn
// boundary consumes the events: a successful merge only bumps the goal counter
// (its report line is the verdict tool's own output), while a conflict, an
// audit failure, a blocked item or a REJECTED/stale verdict becomes a message
// the conductor has to act on.
//
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { readFeatureStatus } from "./archive"
import { normalizeID } from "./id"
import { MERGED_STATUS } from "./status"
import { clearApproval } from "./worker-session"
import { currentReview, finishQueue, worktreePath } from "./task-worktree"

/** The directory the harness owns for worktree state; git-excluded. */
const STATE_DIR = path.join(".nocowboy", "worktrees", ".sessions")
const QUEUE_FILE = "merge-queue.json"
const EVENTS_FILE = "merge-events.json"
const STATE_LOCK = "merge-queue-state.lock"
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

export type MergeStopReason = "conflict" | "audit" | "verify" | "blocked"

export type MergeEvent =
  | { kind: "merged"; ids: string[]; at: string }
  | { kind: "stale"; id: string; error: string; at: string }
  | { kind: "rejected"; id: string; findings: string[]; error: string; at: string }
  | {
      kind: "stopped"
      id: string
      reason: MergeStopReason
      error: string
      conflicts: string[]
      at: string
    }

export type AutoMergeOutcome = "merged" | "queued" | "rejected" | "stale" | "stopped" | "unknown"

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
}

export interface DrainResult {
  ok: boolean
  merged: string[]
  sha?: string
  stopped?: Extract<MergeEvent, { kind: "stopped" }>
  /** Stale/rejected items dropped from the queue without touching the trunk. */
  rejected: Extract<MergeEvent, { kind: "stale" | "rejected" }>[]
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

/** Remove one item from the queue (used by REJECTED and a stopped merge). */
export function removePending(root: string, id: string): void {
  withStateLock(root, () => {
    const pending = readPending(root)
    if (!pending.includes(id)) return
    writePending(root, pending.filter((entry) => entry !== id))
  })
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
    const result = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root, stdout: "pipe", stderr: "pipe" })
    if (result.exitCode !== 0) return undefined
    return new TextDecoder().decode(result.stdout).trim() || undefined
  } catch {
    return undefined
  }
}

/** Classify a failed merge so the conductor gets the right instruction. */
export function mergeStopReason(error: string, conflicts: string[]): MergeStopReason {
  if (conflicts.length > 0 || /\bconflict/i.test(error)) return "conflict"
  if (/audit/i.test(error)) return "audit"
  if (/verif|command .* (exited|failed)|test/i.test(error)) return "verify"
  return "blocked"
}

function ownOutcome(root: string, id: string, result: DrainResult): AutoMergeOutcome {
  if (result.merged.includes(id)) return "merged"
  if (result.stopped?.id === id) return "stopped"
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
  return {
    ok: outcome === "merged" || outcome === "queued",
    outcome,
    merged: result.merged,
    ...(outcome === "merged" && result.sha ? { sha: result.sha } : {}),
    ...(rejected ? { error: rejected.error } : {}),
    ...(result.stopped?.id === id
      ? { error: result.stopped.error, conflicts: result.stopped.conflicts, reason: result.stopped.reason }
      : {}),
    ...(result.busy && !rejected ? { error: "another merge owns the queue; the item stays queued" } : {}),
  }
}

/**
 * Drain the queue head-first.
 *
 * The drain lock is taken for the WHOLE run, so a second caller waits instead
 * of merging concurrently — that wait is the serialisation, not a failure.
 * A popped item is removed before `finish` runs: a crash mid-merge cannot
 * replay it, and `reconcile` repairs a merge that landed before its proof.
 */
export async function drainPending(input: { root: string; waitMs?: number }): Promise<DrainResult> {
  const root = input.root
  const lock = path.join(stateDir(root), DRAIN_LOCK)
  const waitMs = input.waitMs ?? DEFAULT_DRAIN_WAIT_MS
  const start = Date.now()
  while (!acquireLock(lock, STALE_LOCK_MS)) {
    if (Date.now() - start >= waitMs) {
      return { ok: false, merged: [], rejected: [], busy: true, error: "another merge owns the queue" }
    }
    await pollDelay(LOCK_POLL_MS)
  }

  const merged: string[] = []
  const rejected: Extract<MergeEvent, { kind: "stale" | "rejected" }>[] = []
  let stopped: Extract<MergeEvent, { kind: "stopped" }> | undefined
  let sha: string | undefined
  let hardError: string | undefined

  try {
    while (true) {
      const popped = withStateLock(root, () => {
        const pending = readPending(root)
        if (pending.length === 0) return undefined
        const [head, ...rest] = pending
        writePending(root, rest)
        return head
      })
      if (!popped.ok) {
        hardError = popped.error
        break
      }
      const id = popped.value
      if (!id) break

      // The verdict must describe the tree that exists NOW. A queued item whose
      // worktree changed after review is stale: it is rejected here, with no
      // trunk effect, and the items behind it are unaffected.
      const gate = currentReview(root, id)
      if (!gate.ok) {
        rejected.push(
          /stale review/i.test(gate.error)
            ? { kind: "stale", id, error: gate.error, at: new Date().toISOString() }
            : { kind: "rejected", id, findings: [], error: gate.error, at: new Date().toISOString() },
        )
        continue
      }

      // Queue semantics: a clean rebase onto a trunk that moved since the
      // review re-anchors the same verdict (the branch's own patch is
      // unchanged). The pre-merge gate above already rejected a verdict the
      // worktree itself contradicts, so this cannot launder post-review code.
      const result = await finishQueue({ root, ids: [id], reanchor: true })
      if (result.ok) {
        merged.push(id)
        sha = result.sha ?? trunkHead(root) ?? sha
        clearApproval(root, id)
        continue
      }

      const error = result.error ?? "the merge failed"
      const conflicts = result.conflicts ?? []
      stopped = {
        kind: "stopped",
        id,
        reason: mergeStopReason(error, conflicts),
        error,
        conflicts,
        at: new Date().toISOString(),
      }
      // A conflict keeps the worktree; the queue stops so nothing merges over
      // it. Force-merge does not exist anywhere in this path.
      break
    }
  } finally {
    releaseLock(lock)
  }

  const events: MergeEvent[] = []
  if (merged.length > 0) events.push({ kind: "merged", ids: merged, at: new Date().toISOString() })
  events.push(...rejected)
  if (stopped) events.push(stopped)
  appendEvents(root, events)

  return {
    ok: !stopped && rejected.length === 0 && !hardError,
    merged,
    ...(sha ? { sha } : {}),
    ...(stopped ? { stopped } : {}),
    rejected,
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
}): Promise<AutoMergeResult> {
  const id = normalizeID(input.id)
  if (!id) return { ok: false, outcome: "rejected", merged: [], error: `invalid feature id: ${JSON.stringify(input.id)}` }
  const status = readFeatureStatus(input.root, id)
  if (status && TERMINAL.has(status)) return { ok: true, outcome: "merged", merged: [id] }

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

  const drained = await drainPending({ root: input.root, ...(input.waitMs !== undefined ? { waitMs: input.waitMs } : {}) })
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
}): Promise<AutoMergeResult> {
  if (input.verdict === "REJECTED") {
    return recordRejection({ root: input.root, id: input.id, findings: input.findings ?? [] })
  }
  return enqueueApproved({
    root: input.root,
    id: input.id,
    ...(input.waitMs !== undefined ? { waitMs: input.waitMs } : {}),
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
    lines.push(
      `Auto-merge stopped on "${event.id}" (${event.reason}); the worktree was kept.`,
      event.error,
      event.reason === "audit"
        ? "Fix the audit finding before this item can merge."
        : event.reason === "verify"
          ? "Fix the failing verification before this item can merge."
          : "Resolve the blocker above inside the worktree, then review and approve the item again.",
    )
  }
  return { merged, text: lines.join("\n").trim() }
}
