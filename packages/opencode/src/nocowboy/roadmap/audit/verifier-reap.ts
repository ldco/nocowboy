// Killing verifier groups left behind by a dead app, and the exit handlers.

import { readdirSync } from "node:fs"
import path from "node:path"
import { reapStaleAuditLocks } from "./lock"
import { procAlive, readProcStartTime, removeRegistryFile } from "./procs"
import {
  type VerifierRecord,
  killTree,
  liveVerifiers,
  readVerifierRecord,
  verifierRegistryDir,
} from "./verifier-registry"

/** Records in the registry directory, or none when it cannot be read. */
function registryNames(): string[] | undefined {
  try {
    return readdirSync(verifierRegistryDir())
  } catch {
    return undefined
  }
}

/**
 * Kill verifier groups whose owning app died without reaping them (SIGKILL,
 * crash, restart). Safe by construction: an entry is only killed when the group
 * leader's current start time equals the recorded one, i.e. it is the very
 * process the dead app spawned and not a reused pgid.
 */
export async function reapStaleVerifiers(): Promise<number> {
  reapStaleAuditLocks()
  if (process.platform === "win32") return 0
  const names = registryNames()
  if (!names) return 0
  const dir = verifierRegistryDir()
  let reaped = 0
  for (const name of names) {
    if (await reapRegistryEntry(dir, name)) reaped++
  }
  return reaped
}

/**
 * Kill one stale registry entry. Returns true when a live group was actually
 * killed; false for entries that were dropped or belong to a live app.
 */
async function reapRegistryEntry(dir: string, name: string): Promise<boolean> {
  if (!name.endsWith(".json")) return false
  const file = path.join(dir, name)
  const record = readVerifierRecord(file)
  if (!record) {
    removeRegistryFile(file)
    return false
  }
  // This process owns the entry: the verifier is live or already reaped here.
  if (record.appPid === process.pid) return false
  // The owning app is alive, so it remains responsible for its verifier.
  if (procAlive(record.appPid)) return false
  const starttime = readProcStartTime(record.pgid)
  // Group already gone (no /proc entry) or the pgid was reused (different
  // start time): drop the entry without killing anything.
  if (!starttime || starttime !== record.starttime) {
    removeRegistryFile(file)
    return false
  }
  try {
    process.kill(-record.pgid, "SIGTERM")
  } catch {
    removeRegistryFile(file)
    return false
  }
  // Give the tree a moment to shut down, then SIGKILL whatever is left.
  const deadline = Date.now() + 2000
  while (Date.now() < deadline && procAlive(-record.pgid)) await Bun.sleep(50)
  if (procAlive(-record.pgid)) {
    try {
      process.kill(-record.pgid, "SIGKILL")
    } catch {
      // Already gone.
    }
  }
  removeRegistryFile(file)
  return true
}

/** Registry entries owned by this process whose group is exactly as recorded. */
function ownedRecords(): Array<{ file: string; record: VerifierRecord }> {
  const names = registryNames() ?? []
  const owned: Array<{ file: string; record: VerifierRecord }> = []
  for (const name of names) {
    if (!name.endsWith(".json")) continue
    const file = path.join(verifierRegistryDir(), name)
    const record = readVerifierRecord(file)
    if (!record) {
      removeRegistryFile(file)
      continue
    }
    if (record.appPid !== process.pid) continue
    // Only the exact group registered here may be signalled.
    if (readProcStartTime(record.pgid) === record.starttime) owned.push({ file, record })
    else removeRegistryFile(file)
  }
  return owned
}

/**
 * Shutdown path: stop the verifier groups THIS process still owns.
 *
 * `installVerifierReaper`'s signal handlers kill live in-process verifiers, but
 * a clean shutdown request (RPC `shutdown` from the TUI thread) is not a signal:
 * without this the detached groups outlive the app. Registry entries written by
 * this pid cover the group even when the in-memory handle was lost.
 */
export async function stopOwnedVerifiers(): Promise<number> {
  let stopped = 0
  for (const proc of liveVerifiers) {
    try {
      killTree(proc)
      stopped++
    } catch {
      // Already gone.
    }
  }
  liveVerifiers.clear()
  if (process.platform === "win32") return stopped
  const owned = ownedRecords()
  if (owned.length === 0) return stopped
  // One shared grace window, not one per verifier: the shutdown RPC is bounded,
  // and N sequential 2 s waits would let the last group outlive the owner.
  for (const { record } of owned) {
    try {
      process.kill(-record.pgid, "SIGTERM")
    } catch {
      // Already gone.
    }
  }
  const deadline = Date.now() + 2000
  let alive = owned.filter(({ record }) => procAlive(-record.pgid))
  while (alive.length > 0 && Date.now() < deadline) {
    await Bun.sleep(50)
    alive = alive.filter(({ record }) => procAlive(-record.pgid))
  }
  for (const { record } of alive) {
    try {
      process.kill(-record.pgid, "SIGKILL")
    } catch {
      // Already gone.
    }
  }
  for (const { file } of owned) removeRegistryFile(file)
  return stopped + owned.length
}

let verifierReaperInstalled = false

/** Install the exit/signal handlers that kill this process's verifier groups. */
export function installVerifierReaper(): void {
  if (verifierReaperInstalled) return
  verifierReaperInstalled = true
  // A previous app may have died without running any handler. Its registry
  // entries are the only record of those orphaned groups.
  void reapStaleVerifiers()
  const reap = () => {
    for (const proc of liveVerifiers) {
      try {
        killTree(proc)
      } catch {
        // Already gone.
      }
    }
    liveVerifiers.clear()
  }
  // Normal exit (quit key, process.exit) and a drained event loop.
  process.on("exit", reap)
  process.on("beforeExit", reap)
  // A closed terminal sends SIGHUP; a supervisor/subagent stop sends SIGTERM;
  // Ctrl-C / kill / a crash sends SIGINT / SIGQUIT / SIGABRT. Reap, then let
  // the default disposition terminate this process.
  for (const signal of ["SIGHUP", "SIGTERM", "SIGINT", "SIGQUIT", "SIGABRT"] as const) {
    process.on(signal, () => {
      reap()
      process.removeAllListeners(signal)
      process.kill(process.pid, signal)
    })
  }
}
