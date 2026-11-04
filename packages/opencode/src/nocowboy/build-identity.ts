//
// nocowboy_change — build identity for client/server attach and state-machine
// tools.
//
// Incident 2026-11-04: a TUI and a `serve` process from three different builds
// were alive at once. The old server answered on the same port, attached
// sessions, and ran a `worktree(finish)` whose merge/audit state machine no
// longer matched the source it was serving. The version string alone (1.11.2)
// was identical across builds, so nothing could detect the skew.
//
// A build id is the version plus the git commit and the wall-clock build time.
// Bundled binaries get it embedded by script/build.ts. Source runs derive the
// same shape from the checkout. The id is exposed by `/global/health`, by
// `--version`, and by the state-machine tools (worktree, roadmap_audit).
//
import { InstallationBuildKind, InstallationVersion } from "@nocowboy/core/installation/version"
import { statSync } from "node:fs"

declare const NOCOWBOY_BUILD_ID: string | undefined
declare const NOCOWBOY_BUILD_TIME: string | undefined

export interface Stat {
  dev: number
  ino: number
  size: number
  mtimeMs: number
}

export interface ServerIdentity {
  buildId?: string
  buildTime?: string
  /** The server detected that its own executable was replaced on disk. */
  executableReplaced?: boolean
}

const EMBEDDED_ID = typeof NOCOWBOY_BUILD_ID === "string" && NOCOWBOY_BUILD_ID.length > 0 ? NOCOWBOY_BUILD_ID : undefined
const EMBEDDED_TIME =
  typeof NOCOWBOY_BUILD_TIME === "string" && NOCOWBOY_BUILD_TIME.length > 0 ? NOCOWBOY_BUILD_TIME : undefined

let sourceCache: { sha: string; startedAt: string } | undefined

function gitSha(): string {
  if (sourceCache) return sourceCache.sha
  const result = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], {
    cwd: process.cwd(),
    stdout: "pipe",
    stderr: "pipe",
  })
  const sha = result.exitCode === 0 ? new TextDecoder().decode(result.stdout).trim() : ""
  sourceCache = { sha: sha || "unknown", startedAt: new Date().toISOString() }
  return sourceCache.sha
}

function env(name: "NOCOWBOY_BUILD_ID" | "NOCOWBOY_BUILD_TIME"): string | undefined {
  const value = process.env[name]?.trim()
  return value ? value : undefined
}

/** True when the running process was produced by script/build.ts (not `bun run src`). */
export function bundled(): boolean {
  return EMBEDDED_ID !== undefined
}

/** Version + git sha + build timestamp. Never empty, never the bare version. */
export function id(): string {
  const override = env("NOCOWBOY_BUILD_ID")
  if (override) return override
  if (EMBEDDED_ID) return EMBEDDED_ID
  return `source:${InstallationVersion}:${gitSha()}`
}

export function timestamp(): string {
  const override = env("NOCOWBOY_BUILD_TIME")
  if (override) return override
  if (EMBEDDED_TIME) return EMBEDDED_TIME
  // Source runs get a stable timestamp for the life of the process, not a new
  // value on every call.
  gitSha()
  return sourceCache!.startedAt
}

export function kind(): string {
  return InstallationBuildKind
}

/** A compact label safe for a single tool-output line. */
export function label(): string {
  const value = id()
  return value.length > 80 ? `${value.slice(0, 77)}...` : value
}

function statOf(file: string): Stat | undefined {
  try {
    const stat = statSync(file)
    return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs }
  } catch {
    return undefined
  }
}

// Capture the executable's identity at process start. Comparing later against
// a lazily-captured baseline would miss a replacement that happened before the
// first health check — exactly the long-lived-daemon case.
const STARTUP_STAT: Stat | undefined = EMBEDDED_ID ? statOf(process.execPath) : undefined

/**
 * Pure predicate: did the executable on disk change since the process started?
 *
 * A release binary is a single file. When it is rebuilt in place the running
 * process keeps executing the old inode (Linux reports the path as `(deleted)`),
 * but `stat(process.execPath)` now points at the new file. Comparing the two
 * snapshots detects exactly the incident's stale-daemon condition.
 */
export function executableChanged(before: Stat | undefined, after: Stat | undefined): boolean {
  if (!before || !after) return true
  return before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs
}

/**
 * Has the binary this process is executing been replaced on disk?
 *
 * Only meaningful for a bundled build: in a source run `process.execPath` is the
 * bun interpreter, and its mtime is unrelated to the harness checkout.
 */
export function executableReplaced(): boolean {
  if (!bundled()) return false
  return executableChanged(STARTUP_STAT, statOf(process.execPath))
}

/** Build skew between this process and a server it is talking to. */
export function mismatch(
  server: ServerIdentity | undefined,
  client = id(),
): { mismatch: boolean; reason?: string } {
  if (!server) return { mismatch: true, reason: "the server did not answer the build handshake" }
  if (!server.buildId) return { mismatch: true, reason: "the server did not report a build id" }
  if (server.buildId === client) return { mismatch: false }
  return {
    mismatch: true,
    reason: `client build ${client} does not match server build ${server.buildId}`,
  }
}

/** Refusal text for a state-machine tool that is about to mutate a stale tree. */
export function staleReason(): string | undefined {
  if (!executableReplaced()) return undefined
  return [
    `This server is running build ${id()}, but the executable on disk has been replaced.`,
    "A stale process must not mutate a roadmap or merge a stage: its merge/audit state machine may not match the current source.",
    "Restart the harness (and the TUI attached to it), then retry. No files were changed.",
  ].join("\n")
}

export interface HealthPayload {
  healthy: true
  version: string
  buildId: string
  buildTime: string
  buildKind: string
  /** True when this server already observes a replaced executable on disk. */
  executableReplaced: boolean
}

export function health(): HealthPayload {
  return {
    healthy: true,
    version: InstallationVersion,
    buildId: id(),
    buildTime: timestamp(),
    buildKind: kind(),
    executableReplaced: executableReplaced(),
  }
}

export * as BuildIdentity from "./build-identity"
