// kilocode_change - new file
//
// The isolated runner leaves one temp tree per test file. A file killed at its
// per-file deadline never runs its finalizers, so the tree outlives the process;
// before the sweep existed 1602 directories / 469 MB had accumulated in 22 hours
// on one host. These tests pin the two removal rules (dead-owner pid, age) and
// the concurrent-run guard that keeps a live runner's directories intact.

import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { DATA_PREFIX, RUN_LOCK, RUN_PREFIX, acquireLock, alive, removeSync, sweep } from "../../script/test-tmp-sweep"

// A pid that cannot belong to a live process on any supported platform: it is
// above the Linux pid_max ceiling and outside the Win32 pid space.
const DEAD_PID = 2_147_483_646

const root = mkdtempSync(join(tmpdir(), "nocowboy-sweep-test-"))

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

function caseDir(): string {
  return mkdtempSync(join(root, "case-"))
}

function stale(path: string, ageMs = 120_000): void {
  const past = new Date(Date.now() - ageMs)
  utimesSync(path, past, past)
}

describe("tmp sweep", () => {
  test("removes a data dir whose owner pid is gone", async () => {
    const tmp = caseDir()
    const dir = join(tmp, DATA_PREFIX + DEAD_PID)
    mkdirSync(dir)

    expect(alive(DEAD_PID)).toBe(false)
    const result = await sweep({ tmpdir: tmp, staleMs: 60_000 })

    expect(result.removed).toBe(1)
    expect(existsSync(dir)).toBe(false)
  })

  test("keeps a data dir whose owner pid is alive", async () => {
    const tmp = caseDir()
    const dir = join(tmp, DATA_PREFIX + process.pid)
    mkdirSync(dir)

    const result = await sweep({ tmpdir: tmp, staleMs: 1 })

    expect(result.removed).toBe(0)
    expect(result.kept).toBe(1)
    expect(existsSync(dir)).toBe(true)
  })

  test("keeps a random-name dir younger than the stale threshold", async () => {
    const tmp = caseDir()
    const dir = join(tmp, RUN_PREFIX + "fresh")
    mkdirSync(dir)

    const result = await sweep({ tmpdir: tmp, staleMs: 60_000 })

    expect(result.removed).toBe(0)
    expect(existsSync(dir)).toBe(true)
  })

  test("removes a random-name dir older than the stale threshold", async () => {
    const tmp = caseDir()
    const dir = join(tmp, RUN_PREFIX + "old")
    mkdirSync(dir)
    stale(dir)

    const result = await sweep({ tmpdir: tmp, staleMs: 60_000 })

    expect(result.removed).toBe(1)
    expect(existsSync(dir)).toBe(false)
  })

  test("skips age-based removal while another runner holds the lock", async () => {
    const tmp = caseDir()
    const old = join(tmp, RUN_PREFIX + "old")
    const dead = join(tmp, DATA_PREFIX + DEAD_PID)
    mkdirSync(old)
    mkdirSync(dead)
    stale(old)
    writeFileSync(join(tmp, RUN_LOCK), String(process.ppid))

    const result = await sweep({ tmpdir: tmp, staleMs: 60_000 })

    expect(result.skipped).toBe(true)
    expect(result.lock).toBe(process.ppid)
    expect(existsSync(old)).toBe(true)
    // A dead owner is garbage regardless of the lock.
    expect(existsSync(dead)).toBe(false)
  })

  test("acquireLock claims an empty lock and releases only its own", async () => {
    const tmp = caseDir()
    const lock = await acquireLock(tmp)

    expect(lock.ok).toBe(true)
    expect(readFileSync(join(tmp, RUN_LOCK), "utf8")).toBe(String(process.pid))
    lock.releaseSync()
    expect(existsSync(join(tmp, RUN_LOCK))).toBe(false)
    // Releasing twice is a no-op, not a throw.
    lock.releaseSync()
  })

  test("acquireLock refuses a live foreign owner", async () => {
    const tmp = caseDir()
    writeFileSync(join(tmp, RUN_LOCK), String(process.ppid))

    const lock = await acquireLock(tmp)

    expect(lock.ok).toBe(false)
    expect(lock.pid).toBe(process.ppid)
    // The foreign lock is not ours to remove.
    lock.releaseSync()
    expect(readFileSync(join(tmp, RUN_LOCK), "utf8")).toBe(String(process.ppid))
  })

  test("acquireLock replaces a stale lock", async () => {
    const tmp = caseDir()
    writeFileSync(join(tmp, RUN_LOCK), String(DEAD_PID))

    const lock = await acquireLock(tmp)

    expect(lock.ok).toBe(true)
    expect(readFileSync(join(tmp, RUN_LOCK), "utf8")).toBe(String(process.pid))
    lock.releaseSync()
  })

  test("force removes a fresh random dir when no test process is alive", async () => {
    const tmp = caseDir()
    const dir = join(tmp, RUN_PREFIX + "fresh")
    mkdirSync(dir)

    const result = await sweep({ tmpdir: tmp, staleMs: 60_000, force: true })

    expect(result.removed).toBe(1)
    expect(existsSync(dir)).toBe(false)
  })

  test("force keeps random dirs while a live data dir names a running test process", async () => {
    const tmp = caseDir()
    const fresh = join(tmp, RUN_PREFIX + "fresh")
    const owner = join(tmp, DATA_PREFIX + process.pid)
    mkdirSync(fresh)
    mkdirSync(owner)

    const result = await sweep({ tmpdir: tmp, staleMs: 60_000, force: true })

    expect(result.removed).toBe(0)
    expect(existsSync(fresh)).toBe(true)
    expect(existsSync(owner)).toBe(true)
  })

  test("removeSync is idempotent", () => {
    const tmp = caseDir()
    const dir = join(tmp, RUN_PREFIX + "data")
    mkdirSync(dir)

    removeSync(dir)
    removeSync(dir)
    expect(existsSync(dir)).toBe(false)
  })
})
