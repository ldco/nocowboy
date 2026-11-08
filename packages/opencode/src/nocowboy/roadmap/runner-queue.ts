// Durable shared item queue for multi-runner mode.
//
// Several runner processes are interchangeable: each one takes the next roadmap
// item from one queue, works only in that item's worktree, and returns the item
// to the queue if its lease expires. The queue is not the roadmap: the roadmap
// says what is ready, this module says who is working on what right now and
// until when.
//
// Atomicity comes from one filesystem lock (`queueDir.lock`), not from shared
// memory: every claim, heartbeat, release and merge enqueue is a short critical
// section, so a race between N processes can produce exactly one claim for one
// item. A claim file is written with a temp file + rename inside that section.
//
// A claim is live while its `expiresAt` is in the future AND its owner is not
// provably dead. The dead-owner check is what makes crash recovery immediate
// (SIGKILL, not a two-minute wait); TTL is the fallback for a frozen process on
// another host. Heartbeats extend the TTL.
//
// Orphan worktrees are reported, never silently deleted here: the policy
// (`keep` = resume, `abort` = discard) is the runner's decision and lives in
// multi-runner.ts.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { harnessStateDir } from "@/nocowboy/workspace/lease"
import { currentBootId, processAlive, withDirLockSync } from "@/nocowboy/workspace/file-lock"

const QUEUE_FILE = "queue.json"
const MERGES_FILE = "merges.json"
const CLAIMS_DIR = "claims"
const RUNNERS_DIR = "runners"
const ATTEMPTS_FILE = "attempts.json"

export const DEFAULT_CLAIM_LEASE_MS = 120_000

export interface RunnerIdentity {
  id: string
  pid?: number
  host?: string
  bootId?: string
  startedAt?: string
}

export interface RunnerRecord {
  id: string
  pid: number
  host: string
  bootId: string
  startedAt: string
  heartbeatAt: string
  expiresAt: string
}

export interface ItemClaim {
  item: string
  runnerId: string
  pid: number
  host: string
  bootId: string
  claimedAt: string
  heartbeatAt: string
  expiresAt: string
  /** How many times this item has been claimed (an expired claim increments it). */
  attempt: number
}

/** Typed refusal: another live runner owns the item. */
export class RunnerClaimRejected extends Error {
  readonly code = "runner_claim_rejected"
  constructor(
    readonly item: string,
    readonly owner: ItemClaim | undefined,
  ) {
    super(
      owner
        ? `Runner "${owner.runnerId}" (pid ${owner.pid}) already holds "${item}" until ${owner.expiresAt}; a second owner is refused.`
        : `"${item}" cannot be claimed right now; another runner is changing its claim.`,
    )
    this.name = "RunnerClaimRejected"
  }
}

export interface QueueOptions {
  /** Claim TTL from `now` (default 120 s). */
  leaseMs?: number
  /** Injectable clock in milliseconds; tests only. */
  now?: () => number
}

export interface ClaimOutcome {
  claim?: ItemClaim
  /** Items whose lease expired and were returned to the queue. */
  recovered: string[]
  /** Recovered items that still have an item worktree on disk. */
  orphans: string[]
}

export interface RecoverOutcome {
  released: string[]
  orphans: string[]
  deadRunners: string[]
}

export interface RunnerQueueStatus {
  queueDir: string
  pending: string[]
  claims: Array<ItemClaim & { live: boolean; worktree: string }>
  holders: Record<string, string>
  runners: Array<RunnerRecord & { live: boolean }>
  orphans: string[]
  merges: string[]
}

/**
 * Shared state dir: `<git-common-dir>/nocowboy-state/runner-queue`, so every
 * worktree sees one queue. It is not `<git-common-dir>/nocowboy` — that path is
 * the project-id file (see `harnessStateDir`).
 */
export function queueDir(root: string): string {
  const dir = harnessStateDir(root)
  if (dir) return path.join(dir, "runner-queue")
  return path.join(path.resolve(root), ".nocowboy", "runner-queue")
}

export function worktreeDirectory(root: string, item: string): string {
  return path.join(path.resolve(root), ".nocowboy", "worktrees", item)
}

function lockDir(root: string): string {
  return `${queueDir(root)}.lock`
}

function safe(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_")
}

function claimFile(root: string, item: string): string {
  return path.join(queueDir(root), CLAIMS_DIR, `${safe(item)}.json`)
}

function runnerFile(root: string, id: string): string {
  return path.join(queueDir(root), RUNNERS_DIR, `${safe(id)}.json`)
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8")
  renameSync(tmp, file)
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T
  } catch {
    // Missing or half-written state means "no record"; the next step rewrites it.
    return undefined
  }
}

function withQueueLock<T>(root: string, fn: () => T): T {
  mkdirSync(path.dirname(lockDir(root)), { recursive: true })
  return withDirLockSync(lockDir(root), fn)
}

function readList(file: string): string[] {
  const parsed = readJson<{ items?: unknown }>(file)
  const items = Array.isArray(parsed?.items) ? parsed.items : []
  return items.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
}

function appendUnique(root: string, file: string, ids: string[]): string[] {
  const current = readList(file)
  const seen = new Set(current)
  let added = 0
  for (const raw of ids) {
    const id = raw.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    current.push(id)
    added++
  }
  if (added > 0) writeJson(file, { items: current })
  return current
}

function removeList(root: string, file: string, ids: readonly string[]): string[] {
  const drop = new Set(ids)
  const current = readList(file)
  const next = current.filter((id) => !drop.has(id))
  if (next.length !== current.length) writeJson(file, { items: next })
  return next
}

function readAttempts(root: string): Record<string, number> {
  const parsed = readJson<Record<string, unknown>>(path.join(queueDir(root), ATTEMPTS_FILE))
  if (!parsed || typeof parsed !== "object") return {}
  const out: Record<string, number> = {}
  for (const [id, value] of Object.entries(parsed)) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) out[id] = Math.trunc(value)
  }
  return out
}

/** Attempts survive recovery, so a reclaimed item shows how often it was retried. */
function bumpAttempt(root: string, item: string): number {
  const attempts = readAttempts(root)
  const next = (attempts[item] ?? 0) + 1
  attempts[item] = next
  writeJson(path.join(queueDir(root), ATTEMPTS_FILE), attempts)
  return next
}

function nowOf(options: QueueOptions): number {
  return options.now?.() ?? Date.now()
}

function identity(runner: RunnerIdentity): RunnerRecord {
  const at = new Date().toISOString()
  return {
    id: runner.id,
    pid: runner.pid ?? process.pid,
    host: runner.host ?? os.hostname(),
    bootId: runner.bootId ?? currentBootId(),
    startedAt: runner.startedAt ?? at,
    heartbeatAt: at,
    expiresAt: at,
  }
}

/** A record is alive until its TTL ends or its owner is provably dead. */
function recordAlive(record: { pid: number; host: string; bootId: string; expiresAt: string }, now: number): boolean {
  const expires = Date.parse(record.expiresAt)
  if (!Number.isFinite(expires) || expires <= now) return false
  if (record.host && record.host !== os.hostname()) return true
  const boot = currentBootId()
  if (record.bootId && boot && record.bootId !== boot) return false
  return processAlive(record.pid)
}

function claimAlive(claim: ItemClaim, now: number): boolean {
  return recordAlive(claim, now)
}

function readClaim(root: string, item: string): ItemClaim | undefined {
  const parsed = readJson<Partial<ItemClaim>>(claimFile(root, item))
  if (!parsed || typeof parsed.item !== "string" || typeof parsed.runnerId !== "string") return undefined
  if (typeof parsed.pid !== "number" || typeof parsed.expiresAt !== "string") return undefined
  return {
    item: parsed.item,
    runnerId: parsed.runnerId,
    pid: parsed.pid,
    host: typeof parsed.host === "string" ? parsed.host : "",
    bootId: typeof parsed.bootId === "string" ? parsed.bootId : "",
    claimedAt: typeof parsed.claimedAt === "string" ? parsed.claimedAt : "",
    heartbeatAt: typeof parsed.heartbeatAt === "string" ? parsed.heartbeatAt : "",
    expiresAt: parsed.expiresAt,
    attempt: typeof parsed.attempt === "number" && Number.isFinite(parsed.attempt) ? Math.max(0, Math.trunc(parsed.attempt)) : 0,
  }
}

function claimFor(input: {
  item: string
  runner: RunnerIdentity
  attempt: number
  now: number
  leaseMs: number
}): ItemClaim {
  const at = new Date(input.now).toISOString()
  return {
    item: input.item,
    runnerId: input.runner.id,
    pid: input.runner.pid ?? process.pid,
    host: input.runner.host ?? os.hostname(),
    bootId: input.runner.bootId ?? currentBootId(),
    claimedAt: at,
    heartbeatAt: at,
    expiresAt: new Date(input.now + input.leaseMs).toISOString(),
    attempt: input.attempt,
  }
}

function leaseOf(options: QueueOptions): number {
  const value = options.leaseMs ?? DEFAULT_CLAIM_LEASE_MS
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : DEFAULT_CLAIM_LEASE_MS
}

/** Reclaim expired claims and dead runner records. Caller holds the queue lock. */
function recoverLocked(root: string, options: QueueOptions): RecoverOutcome {
  const now = nowOf(options)
  const released: string[] = []
  const orphans: string[] = []
  const dir = path.join(queueDir(root), CLAIMS_DIR)
  let entries: string[] = []
  try {
    entries = readdirSync(dir)
  } catch {
    // No claims directory yet: nothing to recover.
    entries = []
  }
  for (const entry of entries) {
    if (!entry.endsWith(".json")) continue
    const claim = readJson<ItemClaim>(path.join(dir, entry))
    if (!claim || typeof claim.item !== "string" || typeof claim.runnerId !== "string") continue
    if (claimAlive(claim, now)) continue
    rmSync(path.join(dir, entry), { force: true })
    released.push(claim.item)
    if (existsSync(worktreeDirectory(root, claim.item))) orphans.push(claim.item)
  }
  const deadRunners: string[] = []
  const runners = path.join(queueDir(root), RUNNERS_DIR)
  let runnerEntries: string[] = []
  try {
    runnerEntries = readdirSync(runners)
  } catch {
    // No runner registry yet.
    runnerEntries = []
  }
  for (const entry of runnerEntries) {
    if (!entry.endsWith(".json")) continue
    const record = readJson<RunnerRecord>(path.join(runners, entry))
    if (!record || typeof record.id !== "string") continue
    if (recordAlive(record, now)) continue
    rmSync(path.join(runners, entry), { force: true })
    deadRunners.push(record.id)
  }
  return { released, orphans, deadRunners }
}

/** Append items to the durable queue (idempotent). */
export function enqueue(root: string, ids: readonly string[]): string[] {
  return withQueueLock(root, () => appendUnique(root, path.join(queueDir(root), QUEUE_FILE), [...ids]))
}

/** Take the next unclaimed item, recovering expired claims first. */
export function claimNext(root: string, runner: RunnerIdentity, options: QueueOptions = {}): ClaimOutcome {
  const leaseMs = leaseOf(options)
  return withQueueLock(root, () => {
    const now = nowOf(options)
    const recovered = recoverLocked(root, options)
    const items = readList(path.join(queueDir(root), QUEUE_FILE))
    for (const item of items) {
      const existing = readClaim(root, item)
      if (existing && claimAlive(existing, now)) continue
      const claim = claimFor({ item, runner, attempt: bumpAttempt(root, item), now, leaseMs })
      writeJson(claimFile(root, item), claim)
      return { claim, recovered: recovered.released, orphans: recovered.orphans }
    }
    return { recovered: recovered.released, orphans: recovered.orphans }
  })
}

/**
 * Claim one named item. A live claim by another runner is a typed refusal, not
 * a silent takeover; the same runner may refresh its own claim.
 */
export function claimItem(root: string, item: string, runner: RunnerIdentity, options: QueueOptions = {}): ItemClaim {
  const leaseMs = leaseOf(options)
  return withQueueLock(root, () => {
    const now = nowOf(options)
    const existing = readClaim(root, item)
    if (existing && existing.runnerId !== runner.id && claimAlive(existing, now)) {
      throw new RunnerClaimRejected(item, existing)
    }
    appendUnique(root, path.join(queueDir(root), QUEUE_FILE), [item])
    const claim = claimFor({ item, runner, attempt: bumpAttempt(root, item), now, leaseMs })
    writeJson(claimFile(root, item), claim)
    return claim
  })
}

/** Extend a claim. Another runner's live claim is a typed refusal. */
export function heartbeat(root: string, item: string, runnerId: string, options: QueueOptions = {}): ItemClaim | undefined {
  const leaseMs = leaseOf(options)
  return withQueueLock(root, () => {
    const now = nowOf(options)
    const existing = readClaim(root, item)
    if (!existing) return undefined
    if (existing.runnerId !== runnerId && claimAlive(existing, now)) {
      throw new RunnerClaimRejected(item, existing)
    }
    if (existing.runnerId !== runnerId) return undefined
    const claim: ItemClaim = {
      ...existing,
      heartbeatAt: new Date(now).toISOString(),
      expiresAt: new Date(now + leaseMs).toISOString(),
    }
    writeJson(claimFile(root, item), claim)
    return claim
  })
}

/** Drop a claim the caller owns; a foreign claim is left untouched. */
export function release(root: string, item: string, runnerId: string): boolean {
  return withQueueLock(root, () => {
    const existing = readClaim(root, item)
    if (!existing || existing.runnerId !== runnerId) return false
    rmSync(claimFile(root, item), { force: true })
    return true
  })
}

/** Return expired items to the queue and report their orphan worktrees. */
export function recover(root: string, options: QueueOptions = {}): RecoverOutcome {
  return withQueueLock(root, () => recoverLocked(root, options))
}

/** Register a runner so status can show which process is alive. */
export function registerRunner(root: string, runner: RunnerIdentity, options: QueueOptions = {}): RunnerRecord {
  const leaseMs = leaseOf(options)
  const now = nowOf(options)
  const record: RunnerRecord = {
    ...identity(runner),
    heartbeatAt: new Date(now).toISOString(),
    expiresAt: new Date(now + leaseMs).toISOString(),
  }
  return withQueueLock(root, () => {
    writeJson(runnerFile(root, record.id), record)
    return record
  })
}

/** Extend a runner record; false when another process replaced it. */
export function heartbeatRunner(root: string, runnerId: string, options: QueueOptions = {}): boolean {
  const leaseMs = leaseOf(options)
  const now = nowOf(options)
  return withQueueLock(root, () => {
    const record = readJson<RunnerRecord>(runnerFile(root, runnerId))
    if (!record || record.id !== runnerId) return false
    writeJson(runnerFile(root, runnerId), {
      ...record,
      heartbeatAt: new Date(now).toISOString(),
      expiresAt: new Date(now + leaseMs).toISOString(),
    })
    return true
  })
}

export function removeRunner(root: string, runnerId: string): void {
  withQueueLock(root, () => {
    rmSync(runnerFile(root, runnerId), { force: true })
  })
}

export function listRunners(root: string, options: QueueOptions = {}): Array<RunnerRecord & { live: boolean }> {
  const now = nowOf(options)
  const dir = path.join(queueDir(root), RUNNERS_DIR)
  let entries: string[] = []
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  const out: Array<RunnerRecord & { live: boolean }> = []
  for (const entry of entries) {
    if (!entry.endsWith(".json")) continue
    const record = readJson<RunnerRecord>(path.join(dir, entry))
    if (!record || typeof record.id !== "string") continue
    out.push({ ...record, live: recordAlive(record, now) })
  }
  return out.sort((a, b) => a.startedAt.localeCompare(b.startedAt))
}

/** Append merge ids to the one global merge queue (idempotent, FIFO). */
export function enqueueMerges(root: string, ids: readonly string[]): string[] {
  return withQueueLock(root, () => appendUnique(root, path.join(queueDir(root), MERGES_FILE), [...ids]))
}

export function pendingMerges(root: string): string[] {
  return readList(path.join(queueDir(root), MERGES_FILE))
}

export function dequeueMerges(root: string, ids: readonly string[]): string[] {
  if (ids.length === 0) return pendingMerges(root)
  return withQueueLock(root, () => removeList(root, path.join(queueDir(root), MERGES_FILE), ids))
}

/** Read-only view: holders, pending items, live runners and orphans. */
export function status(root: string, options: QueueOptions = {}): RunnerQueueStatus {
  const now = nowOf(options)
  const dir = queueDir(root)
  const claims: RunnerQueueStatus["claims"] = []
  const holders: Record<string, string> = {}
  const orphans: string[] = []
  let entries: string[] = []
  try {
    entries = readdirSync(path.join(dir, CLAIMS_DIR))
  } catch {
    // No claims yet.
    entries = []
  }
  for (const entry of entries) {
    if (!entry.endsWith(".json")) continue
    const claim = readJson<ItemClaim>(path.join(dir, CLAIMS_DIR, entry))
    if (!claim || typeof claim.item !== "string") continue
    const live = claimAlive(claim, now)
    const worktree = worktreeDirectory(root, claim.item)
    const exists = existsSync(worktree)
    claims.push({ ...claim, live, worktree })
    if (live) holders[claim.item] = claim.runnerId
    if (!live && exists) orphans.push(claim.item)
  }
  const runners = listRunners(root, options)
  const pending = readList(path.join(dir, QUEUE_FILE)).filter((item) => holders[item] === undefined)
  return {
    queueDir: dir,
    pending,
    claims: claims.sort((a, b) => a.item.localeCompare(b.item)),
    holders,
    runners,
    orphans: [...new Set(orphans)].sort(),
    merges: readList(path.join(dir, MERGES_FILE)),
  }
}
