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
// `--version`, and by the state-machine tools (worktree, completion_audit).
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
  const result = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { killSignal: "SIGKILL", timeout: 60_000,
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
// first health check — exactly the long-lived-server case.
const STARTUP_STAT: Stat | undefined = EMBEDDED_ID ? statOf(process.execPath) : undefined

/**
 * Pure predicate: did the executable on disk change since the process started?
 *
 * A release binary is a single file. When it is rebuilt in place the running
 * process keeps executing the old inode (Linux reports the path as `(deleted)`),
 * but `stat(process.execPath)` now points at the new file. Comparing the two
 * snapshots detects exactly the incident's stale-server condition.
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

// ── Ordering two builds ────────────────────────────────────────────────────

/**
 * Order of a peer's build against this process's build.
 *
 * `older` — the peer was built before this process and may be replaced.
 * `newer` — replacing it would downgrade a daemon that is ahead of us; keep it.
 * `same`  — identical id.
 * `unknown` — the two ids cannot be ordered (different id shapes, a build id
 *             that carries no version/timestamp, a checkout this repository
 *             does not know). The caller must decide, and the MCP lifecycle
 *             keeps the running process: replacing on an unprovable ordering
 *             is how two live builds oscillate.
 */
export type BuildOrder = "same" | "older" | "newer" | "unknown"

interface ParsedBuild {
  kind: "embedded" | "source"
  version: string
  sha: string
  timestamp?: string
}

// `resolveBuildId` shape: `<version>+<sha>.<ISO timestamp>`.
const EMBEDDED_BUILD = /^(.+?)\+([^+]+)\.(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)$/
// `id()` shape for a source run: `source:<version>:<sha>`.
const SOURCE_BUILD = /^source:([^:]+):(.+)$/

export function parseBuildId(value: string): ParsedBuild | undefined {
  const embedded = EMBEDDED_BUILD.exec(value)
  if (embedded) return { kind: "embedded", version: embedded[1], sha: embedded[2], timestamp: embedded[3] }
  const source = SOURCE_BUILD.exec(value)
  if (source) return { kind: "source", version: source[1], sha: source[2] }
  return undefined
}

/** Numeric dotted version comparison; a prerelease suffix sorts before its release. */
export function compareVersion(left: string, right: string): number {
  const parts = (value: string) => value.split(/[.+-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : part))
  const a = parts(left)
  const b = parts(right)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i]
    const y = b[i]
    if (x === y) continue
    if (x === undefined) return y !== undefined && typeof y === "string" ? 1 : -1
    if (y === undefined) return typeof x === "string" ? -1 : 1
    if (typeof x === "number" && typeof y === "number") return x < y ? -1 : 1
    return String(x) < String(y) ? -1 : 1
  }
  return 0
}

/**
 * Commit ancestry as git sees it. `true`/`false` only when both shas resolve in
 * the current repository; a shallow clone or a foreign checkout answers
 * `undefined` (unknown) instead of guessing.
 */
function isAncestor(ancestor: string, descendant: string, cwd: string): boolean | undefined {
  const hex = /^[0-9a-f]{7,40}$/
  if (!hex.test(ancestor) || !hex.test(descendant)) return undefined
  const result = Bun.spawnSync(["git", "merge-base", "--is-ancestor", ancestor, descendant], { killSignal: "SIGKILL",
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 5_000,
  })
  if (result.exitCode === 0) return true
  if (result.exitCode === 1) return false
  return undefined
}

/**
 * Compare the build a peer reports with this process's build.
 *
 * Release builds order by version, then by embedded build time. Source builds
 * order by version, then by commit ancestry in the current repository. Anything
 * else — a release against a source build of the same version, an id that does
 * not parse, a commit this checkout does not contain — is `unknown`, never a
 * guessed direction.
 */
function orderEmbedded(a: ParsedBuild, b: ParsedBuild): BuildOrder {
  if (a.sha === b.sha) return "same"
  const time = (a.timestamp ?? "").localeCompare(b.timestamp ?? "")
  return time === 0 ? "unknown" : time < 0 ? "older" : "newer"
}
function orderSource(a: ParsedBuild, b: ParsedBuild, cwd: string): BuildOrder {
  if (a.sha === b.sha) return "same"
  if (isAncestor(a.sha, b.sha, cwd) === true) return "older"
  return isAncestor(b.sha, a.sha, cwd) === true ? "newer" : "unknown"
}

export function order(peer: string | undefined, current = id(), cwd = process.cwd()): BuildOrder {
  if (!peer) return "unknown"
  if (peer === current) return "same"
  const a = parseBuildId(peer), b = parseBuildId(current)
  if (!a || !b) return "unknown"
  const version = compareVersion(a.version, b.version)
  if (version !== 0) return version < 0 ? "older" : "newer"
  if (a.kind === "embedded" && b.kind === "embedded") return orderEmbedded(a, b)
  if (a.kind === "source" && b.kind === "source") return orderSource(a, b, cwd)
  return "unknown"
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
