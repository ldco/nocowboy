// Per-item environment isolation for e2e / Playwright runs.
//
// Two e2e runs that share a port, a database file or a report directory produce
// false FAILs: one run binds the port the other expects, or both write the same
// SQLite file. Each item now gets a lease that owns its ports (reserved with
// cross-process lock files), a private temp directory and a private database
// path. The lease is injected into the e2e command environment and removed on
// finish/abort, so a cancelled run cannot leave artifacts behind.
//
// Port locks survive a process crash; a lock whose recorded pid is dead is
// reclaimed instead of blocking the range forever.

import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, unlinkSync, writeSync } from "node:fs"
import path from "node:path"
import { resolveGovernorLimits, stableHash, type GovernorLimits } from "./limits"

function environmentError(message: string): Error {
  const error = new Error(message)
  error.name = "EnvironmentError"
  return error
}

interface EnvironmentLease {
  id: string
  root: string
  item: string
  ports: number[]
  directory: string
  database: string
  env: Record<string, string>
  release(): void
}

export interface EnvironmentStats {
  activeLeases: number
  items: string[]
}

interface LeaseEntry {
  lease: EnvironmentLease
  references: number
}

interface LeaseInput {
  root: string
  item: string
  /** How many ports the e2e run needs (default 2: app + api). */
  ports?: number
  limits?: GovernorLimits
}

const leases = new Map<string, LeaseEntry>()

function safeId(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "item"
}

function leaseKey(root: string, item: string): string {
  return `${path.resolve(root)}\u0000${item}`
}

function governorDir(root: string): string {
  return path.join(root, ".nocowboy", "governor")
}

function portDir(root: string): string {
  return path.join(governorDir(root), "ports")
}

function tempRoot(root: string): string {
  return path.join(governorDir(root), "tmp")
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

function lockIsStale(lock: string): boolean {
  try {
    const raw = readFileSync(lock, "utf-8").trim()
    const pid = Number(raw.split(/\s+/)[0])
    if (pidAlive(pid)) return false
    const ageMs = Date.now() - statSync(lock).mtimeMs
    // A lock with no pid is reclaimed once it is older than one minute; this
    // covers a crash between `open` and `write` without racing a live writer.
    return pid > 0 || ageMs > 60_000
  } catch {
    return true
  }
}

function reservePort(root: string, port: number): boolean {
  const dir = portDir(root)
  mkdirSync(dir, { recursive: true })
  const lock = path.join(dir, `${port}.lock`)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lock, "wx")
      try {
        writeSync(fd, `${process.pid}\n${Date.now()}\n`)
      } finally {
        closeSync(fd)
      }
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      if (!lockIsStale(lock)) return false
      try {
        unlinkSync(lock)
      } catch {
        // Another allocator reclaimed it first: retry the exclusive open.
      }
    }
  }
  return false
}

function allocatePorts(root: string, item: string, count: number, limits: GovernorLimits): number[] {
  const ports: number[] = []
  const offset = stableHash(`${path.resolve(root)}:${item}`) % limits.portRangeSize
  for (let step = 0; step < limits.portRangeSize && ports.length < count; step += 1) {
    const port = limits.portRangeStart + ((offset + step) % limits.portRangeSize)
    if (ports.includes(port)) continue
    if (reservePort(root, port)) ports.push(port)
  }
  if (ports.length < count) {
    for (const port of ports) releasePort(root, port)
    throw environmentError(
      `no free e2e port in ${limits.portRangeStart}..${limits.portRangeStart + limits.portRangeSize - 1} for "${item}"`,
    )
  }
  return ports
}

function releasePort(root: string, port: number): void {
  try {
    unlinkSync(path.join(portDir(root), `${port}.lock`))
  } catch {
    // Already released or reclaimed: cleanup is idempotent.
  }
}

function buildLease(input: LeaseInput): EnvironmentLease {
  const limits = input.limits ?? resolveGovernorLimits()
  const root = path.resolve(input.root)
  const item = input.item
  const count = Math.max(1, Math.floor(input.ports ?? 2))
  const ports = allocatePorts(root, item, count, limits)
  const hash = stableHash(`${root}:${item}`).toString(16)
  const directory = path.join(tempRoot(root), `${safeId(item)}-${hash}`)
  const lease: EnvironmentLease = {
    id: `${safeId(item)}-${hash}`,
    root,
    item,
    ports,
    directory,
    database: path.join(directory, "e2e.sqlite"),
    env: {},
    release: () => {
      releaseEnvironmentLease(lease)
    },
  }
  try {
    rmSync(directory, { recursive: true, force: true })
    mkdirSync(directory, { recursive: true })
  } catch (error) {
    for (const port of ports) releasePort(root, port)
    throw error
  }
  const first = ports[0] ?? limits.portRangeStart
  const environments: Record<string, string> = {
    PORT: String(first),
    E2E_PORT: String(first),
    SERVER_PORT: String(first),
    APP_PORT: String(ports[0] ?? first),
    API_PORT: String(ports[1] ?? first),
    BASE_URL: `http://127.0.0.1:${first}`,
    DATABASE_URL: `file:${lease.database}`,
    NOCOWBOY_E2E_DB: lease.database,
    TMPDIR: directory,
    NOCOWBOY_E2E_TMP: directory,
  }
  lease.env = environments
  leases.set(leaseKey(root, item), { lease, references: 1 })
  return lease
}

/**
 * Acquire (or reuse) the isolated environment for one item. A second call for
 * the same item returns the same ports and directories and only increments the
 * reference count, so concurrent verify commands share one environment instead
 * of racing two.
 */
export function acquireEnvironmentLease(input: LeaseInput): EnvironmentLease {
  const key = leaseKey(input.root, input.item)
  const existing = leases.get(key)
  if (existing) {
    existing.references += 1
    return existing.lease
  }
  return buildLease(input)
}

/** Drop one reference; at zero the ports and temp directory are removed. */
export function releaseEnvironmentLease(lease: EnvironmentLease): void {
  const key = leaseKey(lease.root, lease.item)
  const entry = leases.get(key)
  if (!entry) return
  entry.references = Math.max(0, entry.references - 1)
  if (entry.references > 0) return
  leases.delete(key)
  for (const port of entry.lease.ports) releasePort(entry.lease.root, port)
  rmSync(entry.lease.directory, { recursive: true, force: true })
}

/** Force-remove every lease for an item, whatever its reference count. */
export function cleanupEnvironment(root: string, item: string): void {
  const entry = leases.get(leaseKey(root, item))
  if (!entry) return
  leases.delete(leaseKey(root, item))
  for (const port of entry.lease.ports) releasePort(entry.lease.root, port)
  rmSync(entry.lease.directory, { recursive: true, force: true })
}

/** The finish/abort wrapper does not know which root the lease used. */
export function cleanupEnvironmentForItem(item: string): void {
  for (const [key, entry] of [...leases.entries()]) {
    if (entry.lease.item !== item) continue
    leases.delete(key)
    for (const port of entry.lease.ports) releasePort(entry.lease.root, port)
    rmSync(entry.lease.directory, { recursive: true, force: true })
  }
}

export function environmentStats(): EnvironmentStats {
  return {
    activeLeases: leases.size,
    items: [...leases.values()].map((entry) => entry.lease.item).sort(),
  }
}

/** True for commands that start a browser/e2e server and need isolation. */
export function isE2ECommand(command: string): boolean {
  return /\b(?:playwright|cypress|webdriver|puppeteer|e2e|end-to-end)\b/i.test(command)
}
