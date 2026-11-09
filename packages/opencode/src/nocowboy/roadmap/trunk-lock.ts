// The one trunk writer.
//
// A roadmap run may write item worktrees in parallel, but exactly one process
// at a time may mutate the trunk: finish/merge, audit and the roadmap metadata
// files. Without this, two runners read `docs/roadmap.json`, merge different
// branches and the later write silently drops the earlier status.
//
// The lock lives in the shared git dir (`<git-common-dir>/nocowboy-state/locks`), so
// every worktree and every runner of one repository contends on the same file
// and no lock file ever dirties the trunk. It is reentrant: a finish holds the
// async section, and the roadmap writes inside it take the sync section again.
//
// The lock is the `harness-workspace-lease` primitive applied to a shorter
// section: the same dead-pid/boot-id staleness and metadata, not a second
// concurrency model. A project without a git common dir cannot host
// multi-runner mode at all — that is the same presence check.

import path from "node:path"
import { harnessStateDir, lockKey } from "@/nocowboy/workspace/lease"
import * as Log from "@nocowboy/core/util/log"
import {
  inspectDirLock,
  withDirLock,
  withDirLockSync,
  type LockOwner,
  type LockStatus,
} from "@/nocowboy/workspace/file-lock"

const log = Log.create({ service: "roadmap.trunk-lock" })

interface TrunkLockOptions {
  /** Names the owner for status and error text; never grants authority. */
  runnerId?: string
  staleMs?: number
  timeoutMs?: number
  now?: () => number
}

/**
 * Where the trunk mutex lives. Shared by every worktree of one repository.
 * `<git-common-dir>/nocowboy-state/locks/trunk.lock` — the project-id file lives
 * at `<git-common-dir>/nocowboy`, so the lock must not reuse that name.
 */
export function trunkLockDir(root: string): string {
  const dir = harnessStateDir(root)
  if (dir) return path.join(dir, "locks", "trunk.lock")
  return path.join(path.resolve(root), ".nocowboy", "locks", "trunk.lock")
}

/** True when the workspace-lease primitive exists for this project. */
export function trunkLockAvailable(root: string): boolean {
  return lockKey(root) !== undefined
}

function options(root: string, input: TrunkLockOptions) {
  return {
    ...(input.staleMs !== undefined ? { staleMs: input.staleMs } : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.now ? { now: input.now } : {}),
    ...(input.runnerId ? { detail: { runner_id: input.runnerId } } : {}),
  }
}

/**
 * Default wait for a foreign trunk section. The trunk is only ever held by one
 * writer, and a real section is milliseconds; a merge or an audit that may take
 * minutes asks for more at its own call site (`FOREIGN_SECTION_WAIT_MS`). A
 * 30-minute default turned every stray lock into a silent hang.
 */
export const DEFAULT_TRUNK_LOCK_TIMEOUT_MS = 10_000

/**
 * Explicit opt-in for a call site that may legitimately wait through another
 * run's whole section: a merge stack, a verify/audit pass. It is never the
 * default — a default this long turns a stray lock into a silent hang.
 */
export const FOREIGN_SECTION_WAIT_MS = 5 * 60_000

/** One trunk critical section (finish, audit, merge queue drain). */
export function withTrunkLock<T>(
  root: string,
  fn: () => Promise<T>,
  input: TrunkLockOptions = {},
): Promise<T> {
  return withDirLock(trunkLockDir(root), fn, {
    ...options(root, input),
    timeoutMs: input.timeoutMs ?? DEFAULT_TRUNK_LOCK_TIMEOUT_MS,
    // A long section belongs to another run, and "finish roadmap" must not look
    // like a hang: name the holder as soon as the wait stops being momentary and
    // repeat every second with the elapsed time. The acquire itself reclaims a
    // stale lock on every poll, so a dead owner never reaches this message.
    waitNoticeMs: 1_000,
    onWait: (event) => {
      log.warn("waiting for the trunk lock", {
        lock: event.lockDir,
        waitedMs: Math.round(event.waited),
        holderPid: event.owner?.pid,
        holderSince: event.owner?.at,
      })
    },
  })
}

/** One short trunk metadata write; nested inside an async section for free. */
export function withTrunkLockSync<T>(root: string, fn: () => T, input: TrunkLockOptions = {}): T {
  return withDirLockSync(trunkLockDir(root), fn, options(root, input))
}

/** Read-only view for status/UI: who holds the trunk writer right now. */
export function trunkLockStatus(root: string, input: { staleMs?: number; now?: () => number } = {}): LockStatus {
  return inspectDirLock(trunkLockDir(root), input)
}

export type { LockOwner }
