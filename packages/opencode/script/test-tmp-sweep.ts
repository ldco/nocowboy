// kilocode_change - new file
//
// Temp-directory hygiene for the isolated test runner.
//
// Every isolated test process owns a temp tree: preload creates
// `opencode-test-data-<pid>`, the fixture helper creates `opencode-test-<rand>`.
// A process killed by the runner's per-file deadline never runs its JS
// finalizers (`afterAll`, `Symbol.asyncDispose`, `Effect` finalizers), so those
// trees stayed in the system temp dir forever. 1602 directories / 469 MB had
// accumulated in 22 hours on one host before this sweep existed.
//
// Rules:
//   - `opencode-test-data-<pid>` names its owner, so it is removed as soon as
//     that pid is gone and kept while the owner is alive.
//   - `opencode-test-<rand>` carries no pid, so it is removed by age only. The
//     threshold is at least twice the per-file deadline: a live directory cannot
//     be that old, because the runner kills its process at the deadline.
//   - Age-based removal is skipped while another runner holds the run lock —
//     that runner's oldest directories are still in use.
//   - A lock file makes concurrent runs visible without `ps` and works on every
//     platform.

import os from "os"
import path from "path"
import fs from "fs/promises"
import { readFileSync, rmSync } from "node:fs"

export const RUN_PREFIX = "opencode-test-"
export const DATA_PREFIX = "opencode-test-data-"
export const RUN_LOCK = "opencode-test-run.lock"

/** True when a process with this pid exists. EPERM means it exists but is not ours. */
export function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

/**
 * Idempotent synchronous removal. This is the only form that runs after
 * SIGTERM: the runner gives 400 ms before SIGKILL, and async finalizers lose
 * that race.
 */
export function removeSync(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    // A locked file on Windows is not worth killing a test process for. The
    // next run's sweep retries.
  }
}

export type SweepResult = {
  removed: number
  kept: number
  /** Age-based removal skipped because another runner is live. */
  skipped: boolean
  /** Pid of the live runner that caused `skipped`. */
  lock?: number
}

export async function sweep(input: { tmpdir?: string; staleMs: number; force?: boolean }): Promise<SweepResult> {
  const tmpdir = input.tmpdir ?? os.tmpdir()
  const lock = await readLock(tmpdir)
  const skipped = lock !== undefined && lock !== process.pid && alive(lock)
  let removed = 0
  let kept = 0

  const names = await fs.readdir(tmpdir).catch(() => [] as string[])

  // A live `opencode-test-data-<pid>` is the ground truth that some test process
  // is running: preload creates one per process, even for a raw `bun test` that
  // bypasses this runner. In force mode (end of a run, we hold the lock) random
  // dirs are removed regardless of age, but only when no such process exists.
  const liveOwner = names.some((name) => {
    if (!name.startsWith(DATA_PREFIX)) return false
    const pid = Number(name.slice(DATA_PREFIX.length))
    return Number.isInteger(pid) && pid > 0 && alive(pid)
  })
  const removeFresh = Boolean(input.force) && !liveOwner

  for (const name of names) {
    if (!name.startsWith(RUN_PREFIX)) continue
    const full = path.join(tmpdir, name)
    const pid = name.startsWith(DATA_PREFIX) ? Number(name.slice(DATA_PREFIX.length)) : undefined

    // Owned by one pid: a dead owner means the tree is garbage, whatever its age.
    if (pid !== undefined && Number.isInteger(pid) && pid > 0) {
      if (alive(pid)) {
        kept++
        continue
      }
      if (await gone(full)) removed++
      continue
    }

    if (skipped) {
      kept++
      continue
    }

    const stat = await fs.lstat(full).catch(() => undefined)
    if (!stat?.isDirectory()) continue
    if (!removeFresh && Date.now() - stat.mtimeMs < input.staleMs) {
      kept++
      continue
    }
    if (await gone(full)) removed++
  }

  return { removed, kept, skipped, lock }
}

export type LockResult = {
  ok: boolean
  /** Owner of the live lock that refused us. */
  pid?: number
  /** Idempotent; only removes the lock when this process owns it. */
  releaseSync: () => void
}

/**
 * Claim the run lock atomically (`wx` fails when the file exists), so two runs
 * started in the same millisecond cannot both win. A lock whose owner is gone is
 * stale: its file is replaced and the new run proceeds.
 */
export async function acquireLock(tmpdir = os.tmpdir()): Promise<LockResult> {
  const file = path.join(tmpdir, RUN_LOCK)
  const mine = String(process.pid)

  const releaseSync = () => {
    try {
      if (readFileSync(file, "utf8").trim() === mine) rmSync(file, { force: true })
    } catch {
      // The lock is gone or unreadable: nothing to release.
    }
  }

  const claim = async (): Promise<boolean> => {
    try {
      const handle = await fs.open(file, "wx")
      await handle.writeFile(mine)
      await handle.close()
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      return false
    }
  }

  if (await claim()) return { ok: true, releaseSync }

  const holder = await readLock(tmpdir)
  if (holder !== undefined && holder !== process.pid && alive(holder)) {
    return { ok: false, pid: holder, releaseSync }
  }

  // Stale (or our own leftover) lock: replace it and claim again.
  await fs.rm(file, { force: true }).catch(() => undefined)
  if (await claim()) return { ok: true, releaseSync }

  const again = await readLock(tmpdir)
  return { ok: false, pid: again, releaseSync }
}

async function readLock(tmpdir: string): Promise<number | undefined> {
  const raw = await fs.readFile(path.join(tmpdir, RUN_LOCK), "utf8").catch(() => undefined)
  const pid = raw ? Number(raw.trim()) : NaN
  return Number.isInteger(pid) && pid > 0 ? pid : undefined
}

async function gone(dir: string): Promise<boolean> {
  return fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).then(
    () => true,
    () => false,
  )
}
