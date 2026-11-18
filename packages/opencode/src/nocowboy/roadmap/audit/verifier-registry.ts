// In-process and on-disk tracking of the detached verifier groups.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Global } from "@nocowboy/core/global"
import { readProcStartTime, removeRegistryFile } from "./procs"

type VerifierProc = { pid: number; kill: () => void }

export function killTree(proc: VerifierProc): void {
  if (process.platform !== "win32") {
    try {
      // The verifier may spawn its own children (bun -> tests -> processes).
      // Kill the group so a timed-out audit cannot leave a runaway tree.
      process.kill(-proc.pid, "SIGKILL")
      return
    } catch {
      // Fall through to the direct pid.
    }
  }
  try {
    proc.kill()
  } catch {
    // Already gone.
  }
}

/**
 * Live verifier processes.
 *
 * `detached: true` puts each verifier in its own process group so `killTree`
 * can SIGKILL the whole tree (bun -> tests -> ...) without touching the TUI.
 * The cost: a detached child is NOT killed when this process exits, so closing
 * the TUI (or quitting the app) orphaned a running audit — the 2026-11-05
 * incident where `verify-roadmap --all` kept running after the window closed.
 * Track live procs and reap them on exit and on the signals a closing terminal
 * or supervisor sends.
 */
export const liveVerifiers = new Set<VerifierProc>()

/**
 * Durable verifier registry.
 *
 * In-process tracking cannot survive a SIGKILL or a hard restart: no handler
 * runs, so the detached group (bun -> pnpm -> Playwright) keeps running with
 * nothing pointing at it. `<pgid>.json` names the group, the app that owns it,
 * and the group leader's kernel start time. The start time is what makes a
 * later reap safe: a pgid can be reused, and killing a reused group would kill
 * an unrelated process.
 */
export interface VerifierRecord {
  pgid: number
  appPid: number
  /** Field 22 of `/proc/<pgid>/stat`: the group leader's kernel start time. */
  starttime: string
  command: string
  root: string
  startedAt: string
}

export function verifierRegistryDir(): string {
  return process.env["NOCOWBOY_VERIFIER_REGISTRY_DIR"] ?? path.join(Global.Path.data, "roadmap-verifiers")
}

export function readVerifierRecord(file: string): VerifierRecord | undefined {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<VerifierRecord>
    const pgid = Number(parsed.pgid)
    const appPid = Number(parsed.appPid)
    const starttime = typeof parsed.starttime === "string" ? parsed.starttime : ""
    if (!Number.isInteger(pgid) || pgid <= 0) return undefined
    if (!Number.isInteger(appPid) || appPid <= 0) return undefined
    if (!/^\d+$/.test(starttime)) return undefined
    return {
      pgid,
      appPid,
      starttime,
      command: typeof parsed.command === "string" ? parsed.command : "",
      root: typeof parsed.root === "string" ? parsed.root : "",
      startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
    }
  } catch {
    return undefined
  }
}

export function registerVerifier(proc: { pid: number }, command: string, root: string): VerifierRecord | undefined {
  // Windows has no process groups to kill, so a detached verifier cannot be
  // reaped as a tree there; the registry exists for the POSIX case.
  if (process.platform === "win32") return undefined
  const starttime = readProcStartTime(proc.pid)
  // Without a start time a later reap could not tell this group from a reused
  // pgid, and killing the wrong group is worse than leaking one.
  if (!starttime) return undefined
  const record: VerifierRecord = {
    pgid: proc.pid,
    appPid: process.pid,
    starttime,
    command,
    root,
    startedAt: new Date().toISOString(),
  }
  try {
    const dir = verifierRegistryDir()
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, `${record.pgid}.json`), JSON.stringify(record))
    return record
  } catch {
    // The registry is best-effort: a read-only data dir must not fail an audit.
    return undefined
  }
}

export function unregisterVerifier(pgid: number | undefined): void {
  if (pgid === undefined) return
  removeRegistryFile(path.join(verifierRegistryDir(), `${pgid}.json`))
}
