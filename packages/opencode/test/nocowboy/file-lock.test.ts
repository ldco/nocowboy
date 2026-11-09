// The stale-lock path is a crash path, so these cases are the ones that used to
// wedge a whole project: a lock whose owner died is recreated by `reclaim()`, and
// a second `mkdir` by the acquiring loop always lost against that fresh lock —
// the caller then polled its own live lock until the timeout and reported itself
// as the blocker. The sync path spins on the event loop, so the whole server
// froze; the async default is deliberately short and reports the holder.
//
// Every stale case below therefore asserts a bounded wall clock: the acquire must
// return immediately, not "eventually".

import { afterEach, describe, expect, it } from "bun:test"
import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import path from "node:path"
import {
  DEFAULT_LOCK_TIMEOUT_MS,
  SYNC_TIMEOUT_MS,
  LockTimeout,
  currentBootId,
  processAlive,
  withDirLock,
  withDirLockSync,
  type LockOwner,
} from "@/nocowboy/workspace/file-lock"

const dirs: string[] = []
const children: ChildProcess[] = []

afterEach(() => {
  for (const proc of children.splice(0)) {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL")
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "file-lock-"))
  dirs.push(dir)
  return dir
}

/** A pid that cannot be running: the liveness check itself decides. */
function deadPid(): number {
  for (let pid = 900_000; pid < 1_000_000; pid++) {
    if (!processAlive(pid)) return pid
  }
  throw new Error("no dead pid in the scan window")
}

function lockDir(root: string): string {
  return path.join(root, "trunk.lock")
}

/** A lock left behind by a process that is gone (or by a live one, in tests). */
function leaveLock(root: string, input: { pid: number; ageMs: number; token?: string; host?: string; bootId?: string }): string {
  return leaveAt(lockDir(root), input)
}

/** The same ownership metadata in an arbitrary directory (breaker tests). */
function leaveAt(dir: string, input: { pid: number; ageMs: number; token?: string; host?: string; bootId?: string }): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const owner: LockOwner = {
    token: input.token ?? "abandoned-token",
    pid: input.pid,
    host: input.host ?? hostname(),
    bootId: input.bootId ?? currentBootId(),
    at: new Date(Date.now() - input.ageMs).toISOString(),
  }
  writeFileSync(path.join(dir, "owner.json"), `${JSON.stringify(owner, null, 2)}\n`)
  const stamp = new Date(Date.now() - input.ageMs)
  utimesSync(dir, stamp, stamp)
  return dir
}

function readOwner(dir: string): LockOwner {
  return JSON.parse(readFileSync(path.join(dir, "owner.json"), "utf8")) as LockOwner
}

/** A live process that is not us: the "another run owns the trunk" case. */
function livePid(): number {
  const proc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"], {
    stdio: "ignore",
  })
  children.push(proc)
  if (proc.pid === undefined) throw new Error("failed to spawn a live holder")
  return proc.pid
}

describe("stale lock reclaim", () => {
  it("sync: a dead owner with a fresh heartbeat is acquired immediately", () => {
    const dir = leaveLock(tempRoot(), { pid: deadPid(), ageMs: 0 })
    const started = performance.now()
    const seen = withDirLockSync(dir, () => readOwner(dir))
    const elapsed = performance.now() - started

    expect(elapsed).toBeLessThan(100)
    expect(seen.pid).toBe(process.pid)
    expect(seen.token).not.toBe("abandoned-token")
  })

  it("sync: a dead owner past the stale window is acquired immediately", () => {
    const dir = leaveLock(tempRoot(), { pid: deadPid(), ageMs: 120_000 })
    const started = performance.now()
    const seen = withDirLockSync(dir, () => readOwner(dir))

    expect(performance.now() - started).toBeLessThan(100)
    expect(seen.pid).toBe(process.pid)
  })

  it("async: a dead owner is acquired immediately (fresh and aged heartbeat)", async () => {
    for (const ageMs of [0, 120_000]) {
      const dir = leaveLock(tempRoot(), { pid: deadPid(), ageMs })
      const started = performance.now()
      const seen = await withDirLock(dir, async () => readOwner(dir))

      expect(performance.now() - started).toBeLessThan(100)
      expect(seen.pid).toBe(process.pid)
      expect(seen.token).not.toBe("abandoned-token")
    }
  })

  it("leaves no *.reclaim breaker behind after reclaiming", async () => {
    const dir = leaveLock(tempRoot(), { pid: deadPid(), ageMs: 0 })
    await withDirLock(dir, async () => undefined)

    expect(existsSync(`${dir}.reclaim`)).toBe(false)
    expect(existsSync(dir)).toBe(false)
  })

  it("a dead owner in another boot is not treated as running", () => {
    const dir = leaveLock(tempRoot(), {
      pid: process.pid, // our own pid would look alive on its own boot
      ageMs: 0,
      bootId: "00000000-0000-0000-0000-000000000000",
    })
    const started = performance.now()
    withDirLockSync(dir, () => undefined)

    expect(performance.now() - started).toBeLessThan(SYNC_TIMEOUT_MS)
    expect(existsSync(dir)).toBe(false)
  })
})

describe("live owner still blocks", () => {
  it("async: names the foreign pid and gives up at the timeout", async () => {
    const owner = livePid()
    const dir = leaveLock(tempRoot(), { pid: owner, ageMs: 0 })
    const started = performance.now()
    const error = await withDirLock(dir, async () => undefined, { timeoutMs: 400 }).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(LockTimeout)
    expect((error as LockTimeout).owner?.pid).toBe(owner)
    expect((error as LockTimeout).owner?.pid).not.toBe(process.pid)
    expect(performance.now() - started).toBeGreaterThanOrEqual(350)
  })

  it("sync: waiting for a live owner is bounded by the sync timeout, not 120 s", () => {
    const owner = livePid()
    const dir = leaveLock(tempRoot(), { pid: owner, ageMs: 0 })
    const started = performance.now()
    const error = (() => {
      try {
        withDirLockSync(dir, () => undefined)
        return undefined
      } catch (e) {
        return e
      }
    })()
    const elapsed = performance.now() - started

    expect(error).toBeInstanceOf(LockTimeout)
    expect((error as LockTimeout).owner?.pid).toBe(owner)
    expect(elapsed).toBeGreaterThanOrEqual(SYNC_TIMEOUT_MS - 100)
    expect(elapsed).toBeLessThan(SYNC_TIMEOUT_MS + 2_000)
  }, 10_000)

  it("the sync timeout itself is short enough not to freeze the event loop", () => {
    // The bounds above are relative to the constant, so they cannot catch the
    // constant being raised. This is the ceiling that keeps a sync acquire from
    // stalling the server the way the 120 s default did.
    expect(SYNC_TIMEOUT_MS).toBeLessThanOrEqual(2_000)
  })

  it("sync: an explicit zero budget is a single attempt, not a wait", () => {
    const owner = livePid()
    const dir = leaveLock(tempRoot(), { pid: owner, ageMs: 0 })
    const started = performance.now()
    const error = (() => {
      try {
        withDirLockSync(dir, () => undefined, { timeoutMs: 0 })
        return undefined
      } catch (e) {
        return e
      }
    })()

    expect(error).toBeInstanceOf(LockTimeout)
    expect(performance.now() - started).toBeLessThan(100)
  })

  it("repeats the wait notice while the hold lasts, naming the holder", async () => {
    // One line followed by silence is indistinguishable from a hang: a long
    // foreign section must keep reporting progress and its holder. The clock is
    // injected so the notice cadence is deterministic, not wall-clock flaky.
    const owner = livePid()
    const dir = leaveLock(tempRoot(), { pid: owner, ageMs: 0 })
    const waits: Array<{ owner?: LockOwner; waited: number }> = []
    let clock = 0
    const error = await withDirLock(dir, async () => undefined, {
      timeoutMs: 400,
      waitNoticeMs: 100,
      pollMs: 1,
      now: () => (clock += 40),
      onWait: (event) => waits.push(event),
    }).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(LockTimeout)
    expect(waits.length).toBeGreaterThanOrEqual(2)
    for (const event of waits) expect(event.owner?.pid).toBe(owner)
    expect(waits[waits.length - 1]?.waited).toBeGreaterThan(waits[0]?.waited ?? 0)
  })

  it("keeps the default async wait short enough to surface a stuck holder", () => {
    // A silent multi-minute default is how a stray lock turned into a hang. A
    // caller that expects a long section opts in explicitly.
    expect(DEFAULT_LOCK_TIMEOUT_MS).toBeLessThanOrEqual(15_000)
  })
})

describe("legacy on-disk format", () => {
  it("reclaims a directory written by the old meta.json + heartbeat primitive", () => {
    // Older builds (and the Flock primitive) wrote `meta.json` + a `heartbeat`
    // file with no owner.json. Such a directory must stay reclaimable by age:
    // unknown ownership is not proof of a live owner.
    const root = tempRoot()
    const dir = lockDir(root)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(
      path.join(dir, "meta.json"),
      JSON.stringify({ token: "legacy", pid: deadPid(), hostname: hostname(), bootId: currentBootId(), createdAt: new Date().toISOString() }),
    )
    writeFileSync(path.join(dir, "heartbeat"), "")
    const old = new Date(Date.now() - 120_000)
    utimesSync(dir, old, old)

    const started = performance.now()
    const seen = withDirLockSync(dir, () => readOwner(dir))

    expect(performance.now() - started).toBeLessThan(500)
    expect(seen.pid).toBe(process.pid)
    expect(existsSync(dir)).toBe(false)
  })
})

describe("crashed reaper", () => {
  it("reclaims past a breaker whose reaper died mid-section", () => {
    // A reaper killed between taking the breaker and its `finally` leaves the
    // breaker behind. It names itself, so the next contender detects a dead
    // owner instead of waiting out the whole stale window — a sync acquire
    // gives up long before that.
    const dir = leaveLock(tempRoot(), { pid: deadPid(), ageMs: 120_000 })
    const breaker = `${dir}.reclaim`
    leaveAt(breaker, { pid: deadPid(), ageMs: 0, token: "dead-reaper" })

    const started = performance.now()
    const seen = withDirLockSync(dir, () => readOwner(dir))

    expect(performance.now() - started).toBeLessThan(500)
    expect(seen.pid).toBe(process.pid)
    expect(existsSync(breaker)).toBe(false)
  })

  it("respects a breaker held by a live reaper", () => {
    // Stealing the breaker from a live reaper would let two reapers delete each
    // other's fresh lock, so only a provably dead reaper is evicted.
    const dir = leaveLock(tempRoot(), { pid: deadPid(), ageMs: 120_000 })
    const breaker = `${dir}.reclaim`
    leaveAt(breaker, { pid: process.ppid, ageMs: 0, token: "live-reaper" })
    const started = performance.now()

    expect(() => withDirLockSync(dir, () => undefined, { timeoutMs: 0 })).toThrow(LockTimeout)
    expect(performance.now() - started).toBeLessThan(100)
    expect(existsSync(breaker)).toBe(true)
  })
})

describe("release and reentrancy", () => {
  it("re-acquires after release", () => {
    const dir = lockDir(tempRoot())
    expect(withDirLockSync(dir, () => "first")).toBe("first")
    expect(existsSync(dir)).toBe(false)
    expect(withDirLockSync(dir, () => "second")).toBe("second")
    expect(existsSync(dir)).toBe(false)
  })

  it("a sync section nested in an async section holds the same lock", async () => {
    const dir = lockDir(tempRoot())
    const result = await withDirLock(dir, async () => {
      const token = readOwner(dir).token
      return withDirLockSync(dir, () => ({ token, again: readOwner(dir).token }))
    })

    expect(result.again).toBe(result.token)
    expect(existsSync(dir)).toBe(false)
  })
})
