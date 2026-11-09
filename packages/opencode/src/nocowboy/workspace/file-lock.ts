// Cross-process directory lock shared by the trunk writer and the runner queue.
//
// The workspace lease is a whole-run lock: while one process owns the trunk, a
// second process may not write it. Multi-runner mode needs the opposite shape —
// several runners writing their own worktrees and one short critical section
// around trunk mutations. This module is that critical section.
//
// The lock is a directory (`mkdir` is atomic on every POSIX filesystem and on
// Windows) with an `owner.json` inside it. The directory is the authority;
// metadata only names the owner for status and errors. A lock is reclaimable
// when its owner process is dead (a different boot id proves it) or when its
// heartbeat is older than `staleMs`. A `*.reclaim` breaker directory makes sure
// only one contender performs the stale cleanup, so two reapers can never
// delete the fresh lock the other one just created.
//
// Reentrancy is per process: a sync metadata write inside an async finish does
// not deadlock on the same directory. The depth counter is the only state that
// is not durable — a crash leaves the directory, whose owner pid is then dead
// and whose next acquire reclaims it. Reclaiming returns the token of the lock
// it created: an acquire never re-creates a lock it already holds, or it would
// poll its own fresh lock until the timeout.

import { randomUUID } from "node:crypto"
import {
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"

export interface LockOwner {
  token: string
  pid: number
  host: string
  bootId: string
  at: string
  [key: string]: unknown
}

export interface LockStatus {
  held: boolean
  stale: boolean
  owner?: LockOwner
}

interface LockOptions {
  /** A lock whose heartbeat is older than this is reclaimable (default 60 s). */
  staleMs?: number
  /**
   * How long an acquire waits before throwing. Defaults to
   * `DEFAULT_LOCK_TIMEOUT_MS` (15 s) for the async path and to `SYNC_TIMEOUT_MS`
   * for the sync path: a sync acquire spins on the event loop, so its wait must
   * stay short enough not to freeze the process (see `SYNC_TIMEOUT_MS`). A
   * caller that expects a genuinely long foreign section (a merge, an audit)
   * passes a larger value deliberately.
   */
  timeoutMs?: number
  /** Poll cadence (default 25 ms). */
  pollMs?: number
  /** Heartbeat cadence while async-held (default staleMs / 3). */
  heartbeatMs?: number
  /**
   * Called once, when an acquire has waited longer than `waitNoticeMs` — a long
   * trunk section must not look like a hang. The owner is re-read at that
   * moment, so the caller can say who holds the lock and since when.
   */
  onWait?: (event: { lockDir: string; waited: number; owner: LockOwner | undefined }) => void
  /** Threshold for `onWait` (default 2 s). */
  waitNoticeMs?: number
  /** Extra owner metadata for status; never used for authority. */
  detail?: Record<string, string>
  /** Injectable clock; tests only. */
  now?: () => number
}

/** Typed refusal: the lock did not free up inside its timeout. */
export class LockTimeout extends Error {
  readonly code = "lock_timeout"
  constructor(
    readonly lockDir: string,
    readonly timeoutMs: number,
    readonly owner: LockOwner | undefined,
  ) {
    super(
      `Timed out after ${timeoutMs} ms waiting for ${lockDir}${owner ? ` (held by pid ${owner.pid} since ${owner.at})` : ""}.`,
    )
    this.name = "LockTimeout"
  }
}

const DEFAULT_STALE_MS = 60_000
/**
 * How long an async acquire may wait for a foreign section before it fails.
 * A caller that legitimately expects a long section (a merge, an audit) asks
 * for more explicitly; the default must surface the holder instead of sleeping
 * silently for minutes.
 */
export const DEFAULT_LOCK_TIMEOUT_MS = 15_000
/**
 * Sync acquires spin with `Atomics.wait`, which blocks the event loop, so they
 * must never wait for a foreign owner for minutes: the server stops answering
 * HTTP and every session in the project hangs with it. A real sync section is
 * reentrant (immediate) or free (immediate); genuine cross-process contention
 * on a metadata write is milliseconds. A foreign owner that survives a couple
 * of seconds is not going to release on this schedule, so the caller gets a
 * typed `LockTimeout` instead of a frozen process.
 */
export const SYNC_TIMEOUT_MS = 2_000
/**
 * Age bound for a breaker that carries no owner metadata (written by a build
 * that predates attribution, or left half-created). New breakers name their
 * reaper, so a crashed one is reclaimed by pid and boot id instead of waiting.
 */
const LEGACY_BREAKER_STALE_MS = 60_000
/**
 * How long an acquire may wait before it reports who it is waiting for. The
 * notice repeats every interval, so a long wait shows progress instead of a
 * single line followed by silence.
 */
const DEFAULT_WAIT_NOTICE_MS = 2_000
const DEFAULT_POLL_MS = 25

/** Directory a caller holds, with its reentrancy depth. */
const held = new Map<string, { depth: number; token: string }>()

export function currentBootId(): string {
  try {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
  } catch {
    // Non-Linux hosts have no boot id; liveness then relies on the pid alone.
    return ""
  }
}

export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : ""
    // EPERM means the process exists but belongs to another user.
    return code === "EPERM"
  }
}

function ownerDead(owner: LockOwner): boolean | undefined {
  if (typeof owner.pid !== "number" || owner.pid <= 0) return undefined
  if (owner.host && owner.host !== os.hostname()) return undefined
  const boot = currentBootId()
  // A different boot id proves the recorded owner is gone: the pid, if it is
  // reused at all, belongs to an unrelated process of a later boot. This is the
  // same rule as `Flock.ownerDead` in @nocowboy/core, and the two lock
  // implementations must agree — the trunk lock is documented as that primitive
  // with a shorter section.
  if (owner.bootId && boot && owner.bootId !== boot) return true
  return !processAlive(owner.pid)
}

function readOwner(lockDir: string): LockOwner | undefined {
  try {
    const raw = JSON.parse(readFileSync(path.join(lockDir, "owner.json"), "utf8")) as Partial<LockOwner>
    if (typeof raw.token !== "string" || raw.token.length === 0) return undefined
    if (typeof raw.pid !== "number") return undefined
    return {
      token: raw.token,
      pid: raw.pid,
      host: typeof raw.host === "string" ? raw.host : "",
      bootId: typeof raw.bootId === "string" ? raw.bootId : "",
      at: typeof raw.at === "string" ? raw.at : "",
    }
  } catch {
    // Missing or half-written metadata: the directory itself still counts, and
    // its age decides staleness below.
    return undefined
  }
}

function mtimeMs(file: string): number | undefined {
  try {
    return statSync(file).mtimeMs
  } catch {
    // A vanished path is not a finding: the caller treats it as "no lock".
    return undefined
  }
}

export function inspectDirLock(lockDir: string, options: { staleMs?: number; now?: () => number } = {}): LockStatus {
  const now = options.now?.() ?? Date.now()
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS
  const age = mtimeMs(lockDir)
  if (age === undefined) return { held: false, stale: false }
  const owner = readOwner(lockDir)
  if (owner && ownerDead(owner) === true) return { held: false, stale: true, owner }
  const expired = now - age > staleMs
  return { held: !expired, stale: expired, ...(owner ? { owner } : {}) }
}

function writeOwner(lockDir: string, token: string, options: LockOptions): void {
  const now = options.now?.() ?? Date.now()
  const owner: LockOwner = {
    token,
    pid: process.pid,
    host: os.hostname(),
    bootId: currentBootId(),
    at: new Date(now).toISOString(),
    ...(options.detail ?? {}),
  }
  writeFileSync(path.join(lockDir, "owner.json"), `${JSON.stringify(owner, null, 2)}\n`, { flag: "wx" })
}

/** Try to create the lock once; returns the token or undefined when busy. */
function tryCreate(lockDir: string, options: LockOptions): string | undefined {
  const token = randomUUID()
  try {
    mkdirSync(lockDir, { recursive: false, mode: 0o700 })
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : ""
    if (code !== "EEXIST") throw error
    return undefined
  }
  try {
    writeOwner(lockDir, token, options)
    return token
  } catch (error) {
    // Never leave a directory without metadata: that would hide the owner from
    // every later stale check until the full stale window passed.
    rmSync(lockDir, { recursive: true, force: true })
    throw error
  }
}

/**
 * Reclaim a stale lock; one contender wins through the breaker directory.
 *
 * Returns the token of the lock this call created — `undefined` when the lock
 * was not reclaimed (another contender won the breaker, the owner came back, or
 * the parent directory vanished). The caller MUST use the returned token
 * instead of re-creating the lock: reclaiming already creates it, and a second
 * `mkdir` would always fail `EEXIST` against our own fresh, live lock, leaving
 * us polling ourselves until the timeout.
 */
function reclaim(lockDir: string, options: LockOptions): string | undefined {
  const breaker = `${lockDir}.reclaim`
  try {
    mkdirSync(breaker, { recursive: false, mode: 0o700 })
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : ""
    if (code === "ENOENT") return undefined
    if (code !== "EEXIST") throw error
    // Another contender is reclaiming. Respect a live reaper: its section is a
    // few filesystem calls, so stealing the breaker from it would let two
    // reapers delete each other's fresh lock. A reaper that died mid-section
    // names itself, so it is detected by pid/boot instead of by waiting out the
    // whole stale window — a sync acquire cannot afford that wait.
    const owner = readOwner(breaker)
    const age = mtimeMs(breaker)
    const now = options.now?.() ?? Date.now()
    const legacy = !owner && age !== undefined && now - age > LEGACY_BREAKER_STALE_MS
    if (owner ? ownerDead(owner) === true : legacy) rmSync(breaker, { recursive: true, force: true })
    return undefined
  }
  try {
    // Name the reaper before it touches anything, so a crash inside the section
    // leaves an attributable breaker. Metadata here is informational: a failure
    // to write it must not fail the section.
    try {
      writeOwner(breaker, randomUUID(), options)
    } catch {
      /* the breaker directory itself is what excludes other reapers */
    }
    // Re-check under the breaker: the owner may have released or a previous
    // reaper may have already replaced it.
    if (inspectDirLock(lockDir, options).held) return undefined
    rmSync(lockDir, { recursive: true, force: true })
    return tryCreate(lockDir, options)
  } finally {
    rmSync(breaker, { recursive: true, force: true })
  }
}

function acquireSync(lockDir: string, options: LockOptions): string {
  const timeoutMs = options.timeoutMs ?? SYNC_TIMEOUT_MS
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const deadline = (options.now?.() ?? Date.now()) + timeoutMs
  while (true) {
    const token = tryCreate(lockDir, options)
    if (token) return token
    if (inspectDirLock(lockDir, options).stale) {
      // The reclaimed lock is already ours: use its token, never tryCreate again.
      const reclaimed = reclaim(lockDir, options)
      if (reclaimed) return reclaimed
    }
    const now = options.now?.() ?? Date.now()
    if (now >= deadline) throw new LockTimeout(lockDir, timeoutMs, readOwner(lockDir))
    // Synchronous sleep without a timer: this runs inside sync metadata writes.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(pollMs, deadline - now))
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      clearTimeout(timer)
      resolve()
    }, ms)
  })
}

async function acquire(lockDir: string, options: LockOptions): Promise<string> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const noticeMs = options.waitNoticeMs ?? DEFAULT_WAIT_NOTICE_MS
  const started = options.now?.() ?? Date.now()
  const deadline = started + timeoutMs
  let nextNotice = started + noticeMs
  while (true) {
    const token = tryCreate(lockDir, options)
    if (token) return token
    if (inspectDirLock(lockDir, options).stale) {
      // The reclaimed lock is already ours: use its token, never tryCreate again.
      const reclaimed = reclaim(lockDir, options)
      if (reclaimed) return reclaimed
    }
    const now = options.now?.() ?? Date.now()
    // Repeat the notice: one line followed by silence is indistinguishable from
    // a hang, and a long section is exactly when the caller needs progress.
    if (options.onWait && now >= nextNotice) {
      options.onWait({ lockDir, waited: now - started, owner: readOwner(lockDir) })
      nextNotice = now + noticeMs
    }
    if (now >= deadline) throw new LockTimeout(lockDir, timeoutMs, readOwner(lockDir))
    await delay(Math.min(pollMs, deadline - now))
  }
}

function release(lockDir: string, token: string): void {
  const owner = readOwner(lockDir)
  // A missing or different owner means this lock was reclaimed while we held
  // it: deleting it would destroy the new owner's section.
  if (!owner || owner.token !== token) return
  rmSync(lockDir, { recursive: true, force: true })
}

function key(lockDir: string): string {
  return path.resolve(lockDir)
}

/** Reentrant synchronous critical section. */
export function withDirLockSync<T>(lockDir: string, fn: () => T, options: LockOptions = {}): T {
  const k = key(lockDir)
  const existing = held.get(k)
  if (existing) {
    existing.depth += 1
    try {
      return fn()
    } finally {
      existing.depth -= 1
    }
  }
  // The parent is the caller's shared state directory; create it here so a
  // first-ever lock does not fail with ENOENT inside the atomic mkdir.
  mkdirSync(path.dirname(k), { recursive: true })
  const token = acquireSync(k, options)
  held.set(k, { depth: 1, token })
  try {
    return fn()
  } finally {
    held.delete(k)
    release(k, token)
  }
}

/**
 * Reentrant asynchronous critical section with a heartbeat, so a long merge or
 * audit is not reclaimed as stale by a waiting runner.
 */
export async function withDirLock<T>(
  lockDir: string,
  fn: () => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  const k = key(lockDir)
  const existing = held.get(k)
  if (existing) {
    existing.depth += 1
    try {
      return await fn()
    } finally {
      existing.depth -= 1
    }
  }
  mkdirSync(path.dirname(k), { recursive: true })
  const token = await acquire(k, options)
  held.set(k, { depth: 1, token })
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS
  const heartbeatMs = options.heartbeatMs ?? Math.max(100, Math.floor(staleMs / 3))
  const timer = setInterval(() => {
    // Only our own lock may be refreshed: a reclaimed lock belongs to someone
    // else, and touching it would keep a dead section alive.
    if (readOwner(k)?.token !== token) return
    const now = new Date()
    try {
      utimesSync(k, now, now)
    } catch {
      // A vanished lock is handled by the release token check.
    }
  }, heartbeatMs)
  timer.unref?.()
  try {
    return await fn()
  } finally {
    clearInterval(timer)
    held.delete(k)
    release(k, token)
  }
}
