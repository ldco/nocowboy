// Durable registry of detached child process groups and their owners.
//
// Background commands and worktree runner commands are spawned `detached` so
// their whole group (shell → bun → tests) can be killed at once. The cost: a
// detached group is NOT killed when its owner exits, so closing the TUI with
// Ctrl-C, a crash, or a freeze left `verify-roadmap`, test runners and dev
// servers running with nothing pointing at them (the 2026-11-09 report: "always
// some pid rests!!").
//
// In-process tracking cannot survive a SIGKILL, so each group is recorded on
// disk with two identities:
//   - the group leader's kernel start time (`/proc/<pgid>/stat` field 22), so a
//     reused pgid is never killed;
//   - the owner's pid + start time + boot id, so "the owner is dead" is a fact,
//     not a guess. A live owner stays responsible for its children.
//
// Only entries this module knows are ever signalled: the shared MCP proxy is a
// deliberate long-lived service and is intentionally NOT registered, so the
// reaper cannot kill a proxy another session is using.

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { Global } from "@nocowboy/core/global"
import { currentBootId } from "@/nocowboy/workspace/file-lock"
import { processAlive, processStartTime, signalProcessTree } from "@/nocowboy/process-tree"

export interface ChildRecord {
  /** Process-group id; the group leader's pid because the child is detached. */
  pgid: number
  /** Leader's kernel start time — the identity that survives pgid reuse. */
  starttime: string
  ownerPid: number
  /** Owner's kernel start time; empty when /proc is unavailable. */
  ownerStarttime: string
  ownerBootId: string
  /** What spawned it: "background", "worktree", ... */
  kind: string
  command: string
  root: string
  startedAt: string
}

export function childRegistryDir(): string {
  return process.env["NOCOWBOY_CHILD_REGISTRY_DIR"] ?? path.join(Global.Path.data, "children")
}

function recordPath(pgid: number): string {
  return path.join(childRegistryDir(), `${pgid}.json`)
}

function readRecord(file: string): ChildRecord | undefined {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<ChildRecord>
    const pgid = Number(parsed.pgid)
    if (!Number.isInteger(pgid) || pgid <= 0) return undefined
    if (typeof parsed.starttime !== "string" || !/^\d+$/.test(parsed.starttime)) return undefined
    const ownerPid = Number(parsed.ownerPid)
    if (!Number.isInteger(ownerPid) || ownerPid <= 0) return undefined
    return {
      pgid,
      starttime: parsed.starttime,
      ownerPid,
      ownerStarttime: typeof parsed.ownerStarttime === "string" ? parsed.ownerStarttime : "",
      ownerBootId: typeof parsed.ownerBootId === "string" ? parsed.ownerBootId : "",
      kind: typeof parsed.kind === "string" ? parsed.kind : "",
      command: typeof parsed.command === "string" ? parsed.command : "",
      root: typeof parsed.root === "string" ? parsed.root : "",
      startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
    }
  } catch {
    return undefined
  }
}

/**
 * Record a detached child group. Best-effort by design: a read-only data dir
 * must not make a background command fail to start.
 */
export function registerChild(input: {
  pgid: number
  command: string
  kind: string
  root?: string
  /** Injectable for tests; the live process by default. */
  ownerPid?: number
}): ChildRecord | undefined {
  // Windows has no process groups to signal, so there is nothing to reap there.
  if (process.platform === "win32") return undefined
  const starttime = processStartTime(input.pgid)
  // Without the group leader's start time a later reap could not tell this
  // group from a reused pgid; leaking one entry is better than killing a
  // stranger.
  if (!starttime) return undefined
  const ownerPid = input.ownerPid ?? process.pid
  const record: ChildRecord = {
    pgid: input.pgid,
    starttime,
    ownerPid,
    ownerStarttime: processStartTime(ownerPid) ?? "",
    ownerBootId: currentBootId(),
    kind: input.kind,
    command: input.command,
    root: input.root ? path.resolve(input.root) : "",
    startedAt: new Date().toISOString(),
  }
  try {
    mkdirSync(childRegistryDir(), { recursive: true })
    writeFileSync(recordPath(record.pgid), JSON.stringify(record))
    return record
  } catch {
    return undefined
  }
}

/** Drop the record for a group that exited or was stopped by its owner. */
export function unregisterChild(pgid: number | undefined): void {
  if (pgid === undefined) return
  try {
    rmSync(recordPath(pgid), { force: true })
  } catch {
    // Already gone.
  }
}

function ownerAlive(record: ChildRecord): boolean {
  if (!processAlive(record.ownerPid)) return false
  // A reused owner pid is a different process: its start time gives it away.
  if (record.ownerStarttime && processStartTime(record.ownerPid) !== record.ownerStarttime) return false
  const boot = currentBootId()
  if (record.ownerBootId && boot && record.ownerBootId !== boot) return false
  return true
}

/**
 * True when the recorded group is still the very process that was registered.
 *
 * The leader's start time is the identity that survives pgid reuse. When the
 * leader is gone the pgid cannot be reused while the group still has members,
 * so a live group under that id is still the registered one.
 */
function groupIsOurs(record: ChildRecord): boolean {
  const starttime = processStartTime(record.pgid)
  if (starttime !== undefined) return starttime === record.starttime
  return groupAlive(record.pgid)
}

/** True when any process still answers in the group `pgid`. */
function groupAlive(pgid: number): boolean {
  if (process.platform === "win32" || !Number.isInteger(pgid) || pgid <= 0) return false
  try {
    process.kill(-pgid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Stop a batch of groups: one SIGTERM for all of them, ONE shared grace window,
 * then SIGKILL for survivors.
 *
 * The shared window is the point: stopping N groups one by one would take N ×
 * 2 s, and the TUI's shutdown RPC is bounded — a slow cleanup would let the
 * owner exit with children still alive. Total cost here is ~2 s regardless of N.
 */
async function stopGroups(records: ChildRecord[]): Promise<number> {
  const targets = records.filter((record) => groupIsOurs(record) && groupAlive(record.pgid))
  if (targets.length === 0) return 0
  for (const record of targets) signalProcessTree(record.pgid, "SIGTERM")
  const deadline = Date.now() + 2000
  let alive = targets.filter((record) => groupAlive(record.pgid))
  while (alive.length > 0 && Date.now() < deadline) {
    await sleep(50)
    alive = alive.filter((record) => groupAlive(record.pgid))
  }
  for (const record of alive) signalProcessTree(record.pgid, "SIGKILL")
  return targets.length
}

function listRecords(): string[] {
  try {
    return readdirSync(childRegistryDir()).filter((name) => name.endsWith(".json"))
  } catch {
    return []
  }
}

/**
 * Kill groups whose owner died without reaping them (SIGKILL, crash, freeze,
 * hard restart). An entry owned by a LIVE process is left alone: that owner is
 * still responsible for it, and killing its child would break a running session.
 * Only a group whose kernel start time still matches the record is signalled.
 */
export async function reapOrphanedChildren(): Promise<number> {
  if (process.platform === "win32") return 0
  const orphans: ChildRecord[] = []
  const files = new Map<number, string>()
  for (const name of listRecords()) {
    const file = path.join(childRegistryDir(), name)
    const record = readRecord(file)
    if (!record) {
      try {
        rmSync(file, { force: true })
      } catch {
        // Already gone.
      }
      continue
    }
    if (record.ownerPid === process.pid) continue
    if (ownerAlive(record)) continue
    // The group is already gone or the pgid was reused: drop the entry without
    // signalling anything.
    if (!groupIsOurs(record) || !groupAlive(record.pgid)) {
      try {
        rmSync(file, { force: true })
      } catch {
        // Already gone.
      }
      continue
    }
    orphans.push(record)
    files.set(record.pgid, file)
  }
  const reaped = await stopGroups(orphans)
  for (const record of orphans) {
    const file = files.get(record.pgid)
    if (!file) continue
    try {
      rmSync(file, { force: true })
    } catch {
      // Already gone.
    }
  }
  return reaped
}

/**
 * Shutdown path: stop every group this process spawned before exiting. The
 * identity check keeps a reused pgid from turning shutdown into a random kill.
 */
export async function killOwnedChildren(ownerPid: number = process.pid): Promise<number> {
  if (process.platform === "win32") return 0
  const ownerStarttime = processStartTime(ownerPid)
  const owned: ChildRecord[] = []
  const files = new Map<number, string>()
  for (const name of listRecords()) {
    const file = path.join(childRegistryDir(), name)
    const record = readRecord(file)
    if (!record) continue
    if (record.ownerPid !== ownerPid) continue
    if (record.ownerStarttime && ownerStarttime !== record.ownerStarttime) continue
    owned.push(record)
    files.set(record.pgid, file)
  }
  const killed = await stopGroups(owned)
  for (const record of owned) {
    const file = files.get(record.pgid)
    if (!file) continue
    try {
      rmSync(file, { force: true })
    } catch {
      // Already gone.
    }
  }
  return killed
}
