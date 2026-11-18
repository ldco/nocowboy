// Single-flight lock for completion-audit.

import { createHash } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Global } from "@nocowboy/core/global"
import { procAlive, readProcStartTime, removeRegistryFile } from "./procs"

/**
 * Single-flight lock for completion-audit.
 *
 * Two audits of the same checkout at once share mutable state (`build/`, the
 * database, Playwright) and turn each other's intermediate state into false
 * FAILs, which self-heal then converts into re-opened DONE work. The lock is on
 * disk and keyed by the project root, so it also spans processes and restarts.
 * The owner's kernel start time guards against a reused pid.
 */
export interface AuditLockRecord {
  pid: number
  /** Field 22 of `/proc/<pid>/stat`; empty when the platform has no /proc. */
  starttime: string
  root: string
  at: string
}

export function auditLockDir(): string {
  return process.env["NOCOWBOY_AUDIT_LOCK_DIR"] ?? path.join(Global.Path.data, "roadmap-audit-locks")
}

export function auditLockPath(root: string): string {
  return path.join(auditLockDir(), `${createHash("sha1").update(root).digest("hex").slice(0, 16)}.lock`)
}

function readAuditLock(file: string): AuditLockRecord | undefined {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<AuditLockRecord>
    const pid = Number(parsed.pid)
    if (!Number.isInteger(pid) || pid <= 0) return undefined
    return {
      pid,
      starttime: typeof parsed.starttime === "string" ? parsed.starttime : "",
      root: typeof parsed.root === "string" ? parsed.root : "",
      at: typeof parsed.at === "string" ? parsed.at : "",
    }
  } catch {
    return undefined
  }
}

function lockOwnerAlive(record: AuditLockRecord): boolean {
  if (!procAlive(record.pid)) return false
  const current = readProcStartTime(record.pid)
  // No /proc on this platform: an alive pid is the best evidence available.
  if (current === undefined) return record.starttime === ""
  // A different start time means the pid now belongs to an unrelated process.
  return current === record.starttime
}

/** Take the per-root audit lock; a live owner makes the caller busy. */
export function acquireAuditLock(root: string): { acquired: true; path: string } | { acquired: false; pid?: number } {
  const file = auditLockPath(root)
  try {
    mkdirSync(auditLockDir(), { recursive: true })
  } catch {
    // The write below reports the real problem.
  }
  const record: AuditLockRecord = {
    pid: process.pid,
    starttime: readProcStartTime(process.pid) ?? "",
    root,
    at: new Date().toISOString(),
  }
  const write = () => {
    try {
      writeFileSync(file, JSON.stringify(record), { flag: "wx" })
      return true
    } catch {
      return false
    }
  }
  if (write()) return { acquired: true, path: file }

  const existing = readAuditLock(file)
  if (existing && lockOwnerAlive(existing)) return { acquired: false, pid: existing.pid }

  // A dead owner, a reused pid, or an unreadable lock: reclaim the slot once.
  try {
    rmSync(file, { force: true })
  } catch {
    // Another process may have reclaimed it already.
  }
  if (write()) return { acquired: true, path: file }
  const raced = readAuditLock(file)
  return { acquired: false, ...(raced ? { pid: raced.pid } : {}) }
}

/** Best-effort: drop lock files whose owner died without releasing them. */
export function reapStaleAuditLocks(): void {
  const dir = auditLockDir()
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (!name.endsWith(".lock")) continue
    const file = path.join(dir, name)
    const record = readAuditLock(file)
    if (!record) {
      removeRegistryFile(file)
      continue
    }
    // Never remove the lock this process is holding.
    if (record.pid === process.pid) continue
    if (lockOwnerAlive(record)) continue
    removeRegistryFile(file)
  }
}
