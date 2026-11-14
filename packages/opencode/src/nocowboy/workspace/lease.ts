// Workspace lease — while a roadmap run owns the trunk, the trunk belongs to it.
//
// The prompt-level rule "do not touch the working tree while a run is active"
// is not a concurrency control: goals are per session, `worktree start` is
// idempotent, and a second process can arm its own run. This module is the
// machine gate:
//
//   - `acquire` takes a cross-process `Flock` keyed by the shared git dir for
//     the run's whole duration, with a heartbeat. A second process gets
//     `WorkspaceLocked`, never a second writer.
//   - mutating tools consult `assertToolAllowed` before they touch anything;
//     read-only tools are untouched. A bash command from a non-owner must match
//     a conservative read-only allowlist — an unknown command counts as a write.
//   - subagents inherit the process's lease but are confined to the item
//     worktree they were given; a worker without a directory is refused.
//   - `forceUnlock` stops the run first and only then releases the lock.
//   - `assertTrunkStable` fails a merge when the trunk drifted outside the
//     roadmap metadata paths and names the files.
//
// Metadata next to the lock (owner session, pid, boot id, run id, worktree) is
// for the UI and the error message. Authority is the flock directory: metadata
// is re-read on every check and is never trusted to grant a write.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Flock } from "@nocowboy/core/util/flock"
import * as Log from "@nocowboy/core/util/log"
import { directoryForSession } from "../roadmap/worker-session"

const log = Log.create({ service: "workspace.lease" })

/**
 * Harness state inside the shared git dir. It must never be the bare
 * `nocowboy` entry: `project.ts` keeps the project id in a FILE at
 * `<git-common-dir>/nocowboy`, so a directory at that exact path is ENOTDIR
 * for the project and EEXIST for every lock/queue underneath it. The two
 * namespaces are separate on purpose.
 */
export const HARNESS_STATE_DIR = "nocowboy-state"

/** `<git-common-dir>/nocowboy-state`, shared by every worktree of one repository. */
export function harnessStateDir(root: string): string | undefined {
  const dir = commonDir(root)
  return dir ? path.join(dir, HARNESS_STATE_DIR) : undefined
}

/** Namespace of the metadata file inside the shared git dir. */
const META_REL = path.join(HARNESS_STATE_DIR, "workspace-lease.json")
/** Directory (and branch prefix) of item worktrees, which a run may write. */
export const WORKTREE_REL = path.join(".nocowboy", "worktrees")

/** Paths a roadmap stage may legitimately change in the trunk. */
export const ROADMAP_WRITE_PATHS = [
  "docs/roadmap.json",
  "docs/roadmap-finished.json",
  "docs/ROADMAP.md",
  "docs/CHANGELOG.md",
  "docs/BACKLOG.md",
  "docs/features",
  "docs/attestations",
  "docs/backlog",
]

export function isRoadmapWritePath(file: string): boolean {
  const normalized = file.replace(/\\/g, "/").replace(/^\.\//, "")
  return ROADMAP_WRITE_PATHS.some((allowed) => normalized === allowed || normalized.startsWith(allowed + "/"))
}

export interface WorkspaceOwner {
  sessionID: string
  pid: number
  host: string
  bootId: string
  runId?: string
  worktree?: string
  since: string
  heartbeatAt: string
}

/** Typed refusal: the trunk belongs to another roadmap run. */
export class WorkspaceLocked extends Error {
  readonly code = "workspace_locked"
  constructor(
    readonly owner: WorkspaceOwner | undefined,
    readonly action: string,
  ) {
    // A lock can outlive the process named in its metadata (a crash, a signal,
    // a stale file from an earlier owner). Saying "an active run" then sends a
    // human to stop a run that does not exist; name the state instead.
    const gone = owner !== undefined && ownerAlive(owner) === false
    super(
      [
        gone
          ? `Workspace lease: "${action}" rejected — the trunk lock is held, but its recorded owner is gone.`
          : `Workspace lease: "${action}" rejected — the trunk belongs to an active roadmap run.`,
        owner
          ? `owner session ${owner.sessionID}${owner.runId ? ` · run ${owner.runId}` : ""} · pid ${owner.pid} · since ${owner.since}${owner.worktree ? ` · worktree ${owner.worktree}` : ""}`
          : "owner metadata is unavailable; the lock is held by another process",
        gone
          ? "The lock's heartbeat decides when it is reclaimable: retry shortly, or stop the process that holds it."
          : "Read-only tools keep working. Stop the run, or run /unlock --force to cancel it and release the lock.",
      ].join("\n"),
    )
    this.name = "WorkspaceLocked"
  }
}

export interface LeaseHandle {
  owner: WorkspaceOwner
  release: () => Promise<void>
}

type Held = {
  root: string
  key: string
  owner: WorkspaceOwner
  lease: { release: () => Promise<void> }
  trunk: TrunkFingerprint
  children: Map<string, string>
}

let current: Held | undefined

const commonDirs = new Map<string, string | undefined>()

function gitRaw(root: string, args: string[]): string | undefined {
  // Bun.spawnSync is the allowed sync process seam here: the gate is called
  // from a synchronous tool wrapper and must not become async just to read HEAD.
  const result = Bun.spawnSync(["git", "-C", root, ...args], { killSignal: "SIGKILL",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 10_000,
  })
  if (result.exitCode !== 0) return undefined
  return result.stdout.toString()
}

function git(root: string, args: string[]): string | undefined {
  const raw = gitRaw(root, args)
  return raw === undefined ? undefined : raw.trim()
}

/** The git dir shared by every worktree of one repository. */
export function commonDir(root: string): string | undefined {
  const resolved = path.resolve(root)
  if (commonDirs.has(resolved)) return commonDirs.get(resolved)
  const raw = git(resolved, ["rev-parse", "--git-common-dir"])
  const value = raw ? path.resolve(resolved, raw) : undefined
  commonDirs.set(resolved, value)
  return value
}

export function lockKey(root: string): string | undefined {
  const dir = commonDir(root)
  return dir ? `workspace:${dir}` : undefined
}

function metaPath(root: string): string | undefined {
  const dir = commonDir(root)
  return dir ? path.join(dir, META_REL) : undefined
}

function readOwner(root: string): WorkspaceOwner | undefined {
  const file = metaPath(root)
  if (!file) return undefined
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<WorkspaceOwner>
    if (typeof raw.sessionID !== "string" || typeof raw.pid !== "number") return undefined
    return {
      sessionID: raw.sessionID,
      pid: raw.pid,
      host: typeof raw.host === "string" ? raw.host : "",
      bootId: typeof raw.bootId === "string" ? raw.bootId : "",
      ...(typeof raw.runId === "string" ? { runId: raw.runId } : {}),
      ...(typeof raw.worktree === "string" ? { worktree: raw.worktree } : {}),
      since: typeof raw.since === "string" ? raw.since : "",
      heartbeatAt: typeof raw.heartbeatAt === "string" ? raw.heartbeatAt : "",
    }
  } catch {
    return undefined
  }
}

function writeOwner(root: string, owner: WorkspaceOwner): void {
  const file = metaPath(root)
  if (!file) return
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(owner, null, 2))
    fs.renameSync(tmp, file)
  } catch (error) {
    // Informational only: losing it degrades the UI/error text, never the lock.
    log.warn("failed to write workspace lease metadata", { error })
  }
}

function clearOwner(root: string, owner?: WorkspaceOwner): void {
  const file = metaPath(root)
  if (!file) return
  if (owner) {
    const existing = readOwner(root)
    if (existing && (existing.pid !== owner.pid || existing.sessionID !== owner.sessionID)) return
  }
  try {
    fs.rmSync(file, { force: true })
  } catch (error) {
    log.warn("failed to remove workspace lease metadata", { error })
  }
}

/**
 * Drop lease metadata whose owner is provably gone. The metadata never grants
 * authority, and the flock directory is the source of truth, so a leftover file
 * only misleads the UI and the refusal text — the message told a human to stop
 * a run whose process had already died. Called only when the flock is free.
 */
function clearDeadOwner(root: string): void {
  const recorded = readOwner(root)
  if (!recorded) return
  if (ownerAlive(recorded) !== false) return
  clearOwner(root, recorded)
}

function bootId(): string {
  try {
    return fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
  } catch {
    return ""
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : ""
    return code === "EPERM"
  }
}

/** True when the recorded owner cannot still be running. */
export function ownerAlive(owner: WorkspaceOwner | undefined): boolean | undefined {
  if (!owner || typeof owner.pid !== "number" || owner.pid <= 0) return undefined
  if (owner.host && owner.host !== os.hostname()) return undefined
  const now = bootId()
  if (owner.bootId && now && owner.bootId !== now) return false
  return pidAlive(owner.pid)
}

export interface LeaseStatus {
  held: boolean
  ours: boolean
  stale: boolean
  owner?: WorkspaceOwner
}

/** Async view used by commands (a foreign live owner wins over metadata). */
export async function status(root: string): Promise<LeaseStatus> {
  const key = lockKey(root)
  if (!key) return { held: false, ours: false, stale: false }
  if (current && current.key === key) return { held: true, ours: true, stale: false, owner: current.owner }
  const inspected = Flock.inspectSync(key)
  if (!inspected.held) {
    clearDeadOwner(root)
    return { held: false, ours: false, stale: inspected.stale }
  }
  // The lock directory is the authority. Workspace metadata may be stale (a
  // ghost file from an earlier owner) and must never turn a live lease into
  // "not held": it only names the owner for the UI and the error text. A
  // crashed owner needs no check here — the flock's own meta.json and heartbeat
  // already make `inspectSync` report the lock as stale.
  const owner = readOwner(root)
  return { held: true, ours: false, stale: false, ...(owner ? { owner } : {}) }
}

/** Synchronous view for the TUI; same rule, no waiting. */
export function peek(root: string): LeaseStatus {
  const key = lockKey(root)
  if (!key) return { held: false, ours: false, stale: false }
  if (current && current.key === key) return { held: true, ours: true, stale: false, owner: current.owner }
  const inspected = Flock.inspectSync(key)
  if (!inspected.held) {
    clearDeadOwner(root)
    return { held: false, ours: false, stale: inspected.stale }
  }
  const owner = readOwner(root)
  return { held: true, ours: false, stale: false, ...(owner ? { owner } : {}) }
}

function staleMs(): number {
  const raw = Number(process.env.NOCOWBOY_WORKSPACE_LEASE_STALE_MS)
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 60_000
}

/**
 * Take the trunk lease for a run. Idempotent for the same run session; a
 * different session in this process, or any other process, gets
 * `WorkspaceLocked`.
 */
export async function acquire(input: {
  root: string
  sessionID: string
  runId?: string
  worktree?: string
  staleMs?: number
  heartbeatMs?: number
}): Promise<LeaseHandle> {
  const key = lockKey(input.root)
  if (!key) throw new Error("Workspace lease needs a git repository (git rev-parse --git-common-dir failed).")
  if (current && current.key === key) {
    if (current.owner.sessionID === input.sessionID) {
      return { owner: current.owner, release: () => release(input.root) }
    }
    throw new WorkspaceLocked(current.owner, "workspace lease acquisition")
  }
  const timing = input.staleMs ?? staleMs()
  const lease = await Flock.tryAcquire(key, {
    staleMs: timing,
    heartbeatMs: input.heartbeatMs ?? Math.max(100, Math.floor(timing / 3)),
  })
  if (!lease) {
    const owner = readOwner(input.root)
    if (owner && ownerAlive(owner) === false) clearOwner(input.root, owner)
    throw new WorkspaceLocked(owner, "workspace lease acquisition")
  }
  const now = new Date().toISOString()
  const owner: WorkspaceOwner = {
    sessionID: input.sessionID,
    pid: process.pid,
    host: os.hostname(),
    bootId: bootId(),
    ...(input.runId ? { runId: input.runId } : {}),
    ...(input.worktree ? { worktree: input.worktree } : {}),
    since: now,
    heartbeatAt: now,
  }
  current = {
    root: path.resolve(input.root),
    key,
    owner,
    lease,
    trunk: captureTrunk(input.root),
    children: new Map(),
  }
  writeOwner(input.root, owner)
  log.info("workspace lease acquired", { owner: owner.sessionID, runId: owner.runId, pid: owner.pid })
  return { owner, release: () => release(input.root) }
}

/** Release this process's lease, if it holds one for `root`. */
export async function release(root: string): Promise<void> {
  if (!current) return
  const key = lockKey(root)
  if (!key || current.key !== key) return
  const held = current
  current = undefined
  try {
    await held.lease.release()
  } finally {
    clearOwner(root, held.owner)
    log.info("workspace lease released", { owner: held.owner.sessionID })
  }
}

export function owner(): WorkspaceOwner | undefined {
  return current?.owner
}

export function heldByThisProcess(root: string): boolean {
  const key = lockKey(root)
  return !!key && current?.key === key
}

/** Register a subagent session and the one directory it may write. */
export function registerSubagent(sessionID: string, directory: string): void {
  if (!current) return
  current.children.set(sessionID, path.resolve(directory))
}

export function clearSubagent(sessionID: string): void {
  current?.children.delete(sessionID)
}

/** The item worktree this process already placed a subagent in, if any. */
export function subagentDirectory(sessionID: string): string | undefined {
  return current?.children.get(sessionID)
}

function inside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child))
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

function isWorktreeDirectory(root: string, directory: string): boolean {
  return inside(path.join(root, WORKTREE_REL), directory)
}

// ── Bash classification ────────────────────────────────────────────────────

/**
 * Conservative read-only allowlist. An unknown command is a write: rejecting a
 * legitimate read is a clear error the user can work around, silently allowing
 * a write breaks the lease. Segments are split on shell control operators; any
 * segment that is not recognized rejects the whole command.
 */
const READ_ONLY_COMMANDS = new Set([
  "git",
  "ls",
  "cat",
  "head",
  "tail",
  "grep",
  "rg",
  "find",
  "wc",
  "stat",
  "file",
  "pwd",
  "echo",
  "true",
  "which",
  "uname",
  "whoami",
  "id",
  "date",
  "sleep",
  "printenv",
  "jq",
  "sort",
  "uniq",
  "cut",
  "tr",
  "diff",
  "tree",
  "du",
  "df",
  "ps",
  "lsof",
  "node",
  "bun",
  "tsc",
  "readlink",
  "realpath",
  "basename",
  "dirname",
  "test",
  "command",
])

const READ_ONLY_GIT = new Set([
  "status",
  "log",
  "diff",
  "show",
  "rev-parse",
  "branch",
  "worktree",
  "remote",
  "config",
  "blame",
  "ls-files",
  "cat-file",
  "merge-base",
  "describe",
  "tag",
  "stash",
  "shortlog",
  "reflog",
  "check-ignore",
  "ls-tree",
  "show-ref",
  "for-each-ref",
  "rev-list",
  "grep",
])

// `bun x` runs an arbitrary package and `bun pm` mutates the package state:
// neither is a read, so an unknown command from a non-owner is refused.
/**
 * Device nodes a command may name outside its worktree. The gate cannot tell a
 * read from a write target, so it names the devices that are not workspace
 * files: `/dev/zero` as `dd`'s input must not be refused, and `/dev/null` as a
 * sink writes nothing. Every other absolute path — including another `/dev`
 * node — is judged as an escape.
 */
const DEVICE_SINKS = new Set([
  "/dev/null",
  "/dev/zero",
  "/dev/urandom",
  "/dev/random",
  "/dev/stdin",
  "/dev/stdout",
  "/dev/stderr",
  "/dev/tty",
])

/**
 * Temporary areas a confined command may write to.
 *
 * The gate exists to keep a subagent out of the trunk and out of another item's
 * worktree — a repository. A scratch file under the system temp directory is
 * neither, and refusing it broke every reviewer that captured test output
 * (`/tmp/gov02-ui.log`, `/tmp/nocowboy/gov02`, 2026-11-12). The exception is
 * narrow on purpose: it does not apply when the confinement itself lives inside
 * that temp area, because neighbours there are real checkouts (CI and tests
 * create repositories in `os.tmpdir()`); in that case every outside path is
 * judged as before.
 *
 * Paths are compared as written, without resolving symlinks — the same residual
 * risk the rest of this gate carries. On macOS `/tmp -> /private/tmp`, so a
 * command that names `/tmp/x` is judged against `/tmp`, which is the temp area
 * it asked for; a command that names the resolved `/private/tmp/x` is judged
 * against that string instead.
 */
function tempRoots(): string[] {
  const roots = new Set<string>([path.resolve(os.tmpdir()), path.resolve("/tmp"), path.resolve("/var/tmp")])
  return [...roots]
}

function insideTempArea(value: string, confinement: string): boolean {
  const target = path.resolve(value)
  return tempRoots().some((root) => inside(root, target) && !inside(root, confinement))
}

/** `find` actions that execute a command or write a file. */
const FIND_WRITE_ACTIONS = new Set([
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-delete",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
])

const READ_ONLY_BUN_SUBCOMMANDS = new Set(["test", "typecheck", "lint", "run"])
const READ_ONLY_BUN_SCRIPTS = new Set(["test", "typecheck", "lint", "typecheck:all"])
const READ_ONLY_NODE_FLAGS = new Set(["--version", "-v", "--help", "-h"])

function commandWords(segment: string): string[] {
  return segment
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/^['"]|['"]$/g, ""))
    .filter(Boolean)
}

const REDIRECT_OPERATORS = ["&>>", "&>", ">>", ">"] as const

/**
 * File targets of the redirects in one shell segment.
 *
 * Covers `>`/`>>` with an optional descriptor prefix (`2>`), the `&>`/`&>>`
 * forms, and an operator attached to the previous word (`hi>/tmp/x`). A pure
 * descriptor duplication (`2>&1`, `>&2`, `>&-`) writes no file and is skipped.
 * An operator inside quotes is literal text, not a redirect.
 */
function redirectTargets(segment: string): string[] {
  const targets: string[] = []
  let quote: "'" | '"' | undefined
  let i = 0
  while (i < segment.length) {
    const char = segment[i] ?? ""
    if (quote) {
      if (char === quote) quote = undefined
      i += 1
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      i += 1
      continue
    }
    const operator = REDIRECT_OPERATORS.find((op) => segment.startsWith(op, i))
    if (!operator) {
      i += 1
      continue
    }
    i += operator.length
    if (segment[i] === "&") {
      const next = segment[i + 1] ?? ""
      if (next === "-" || /[0-9]/.test(next)) continue
      i += 1
    }
    while (segment[i] === " " || segment[i] === "\t") i += 1
    let target = ""
    while (i < segment.length) {
      const value = segment[i] ?? ""
      if (value === " " || value === "\t") break
      if (value === "'" || value === '"') {
        const end = segment.indexOf(value, i + 1)
        target += end < 0 ? segment.slice(i + 1) : segment.slice(i + 1, end)
        i = end < 0 ? segment.length : end + 1
        continue
      }
      target += value
      i += 1
    }
    if (target) targets.push(target)
  }
  return targets
}

function segmentReadOnly(segment: string): boolean {
  // A redirection writes a file unless it targets a device the gate treats as
  // read-only.
  for (const target of redirectTargets(segment)) {
    if (!DEVICE_SINKS.has(target) && target !== "&1" && target !== "&2") return false
  }
  // Process substitution can hide a write.
  if (/\$\(|`/.test(segment)) return false
  const words = commandWords(segment)
  const command = words[0]
  if (!command) return true
  if (!READ_ONLY_COMMANDS.has(command)) return false
  // `find` itself only walks, but these actions execute a command or write a
  // file: `find . -exec rm {} \;` is a delete with a read-only-looking name.
  if (command === "find" && words.some((word) => FIND_WRITE_ACTIONS.has(word))) return false
  if (command === "git") {
    const sub = words[1]
    if (!sub || !READ_ONLY_GIT.has(sub)) return false
    // `git branch -d/-D/-m`, `git worktree add/remove/prune`, `git config --set`
    if (sub === "branch" && words.some((word) => /^-[dDmMcC]$/.test(word))) return false
    if (sub === "worktree" && words[2] !== "list") return false
    if (sub === "tag" && words.some((word) => /^-[dDaAsf]$/.test(word))) return false
    if (sub === "stash" && !["list", "show"].includes(words[2] ?? "")) return false
    if (sub === "config" && !words.some((word) => word === "--get" || word === "--list" || word === "-l")) return false
    // `git remote add/set-url/remove` and `git reflog expire/delete` write the
    // shared repository metadata; only the query forms are non-writing.
    if (sub === "remote" && words[2] !== undefined && !["-v", "show", "get-url"].includes(words[2])) return false
    if (sub === "reflog" && words[2] !== undefined && words[2] !== "show") return false
    return true
  }
  if (command === "bun") {
    const sub = words[1]
    if (!sub) return false
    if (!READ_ONLY_BUN_SUBCOMMANDS.has(sub)) return false
    // `bun run <script>` is only read-only for the verifier scripts; any other
    // script may build, publish or write.
    if (sub === "run") return READ_ONLY_BUN_SCRIPTS.has(words[2] ?? "")
    return true
  }
  if (command === "node") {
    return words.slice(1).every((word) => READ_ONLY_NODE_FLAGS.has(word) || word.startsWith("--version"))
  }
  return true
}

/** Shell segments split on control operators; the unit both classifiers see. */
function commandSegments(command: string): string[] {
  return command
    .trim()
    .split(/&&|\|\||[;|\n]/)
    .map((segment) => segment.trim())
    .filter(Boolean)
}

/** True when every segment of the command only reads. */
export function isReadOnlyCommand(command: string): boolean {
  const segments = commandSegments(command)
  if (segments.length === 0) return true
  return segments.every(segmentReadOnly)
}

// ── Command confinement ────────────────────────────────────────────────────

const CD_COMMANDS = new Set(["cd", "pushd"])

export interface CommandScope {
  /** The working directory the command runs in. */
  root: string
  /** The directory the command must not leave. */
  confinement: string
}

/**
 * A word carrying regex syntax is an argument to a pattern matcher, not a path.
 *
 * `rg -n '/\*\*(\d+)' AGENTS.md` names a regular expression; reading its
 * leading `/` as an absolute path refused a legitimate code search inside the
 * item worktree (2026-11-12, DOC-03 worker). A backslash or a parenthesis in a
 * real path argument would have to be escaped, so neither occurs in a path the
 * gate must judge here. Globs (`/*`) stay paths: they can address the filesystem.
 * The anchors `^` and `$` are regex syntax too: `/^export` is a pattern a
 * reviewer greps for, and reading it as a root-level path refused the command
 * (2026-11-12, PM4 reviewer).
 */
const PATTERN_SYNTAX = /[\\()^$]/

/** Absolute path arguments of a segment; word 0 is the executable, not a target. */
function absoluteTargets(words: string[]): string[] {
  const out: string[] = []
  for (const word of words.slice(1)) {
    for (const value of word.split("=")) {
      if (PATTERN_SYNTAX.test(value)) continue
      if (path.isAbsolute(value) || value.startsWith("~/")) out.push(value)
    }
  }
  return out
}

/**
 * Provable escapes of a mutating command out of its confinement.
 *
 * Only what this parser can prove is returned: a `cd` whose target resolves
 * outside, an absolute path argument outside (including a `--flag=/abs` value
 * and a `git -C <abs>`), an absolute redirect target outside (`>`, `>>`, `&>`,
 * `&>>`, with or without a descriptor prefix, attached or not), and a
 * `git config` scope that lives outside the repository (`--global`,
 * `--system`). Device nodes in `DEVICE_SINKS` are not workspace files and are
 * not judged.
 *
 * `..` segments, `$VAR`, command substitution, subshells, symlinks and a tool
 * that writes its own config home without naming an absolute path stay residual
 * risk — the gate refuses what it can read, and `assertTrunkStable` catches the
 * effect on the trunk at merge time rather than the gate guessing at a command
 * it cannot parse. The cwd is tracked across `cd` segments so `cd sub && cd ..`
 * inside the confinement is not a false positive.
 */
export function commandEscapes(command: string, scope: CommandScope): string[] {
  const confinement = path.resolve(scope.confinement)
  const escapes: string[] = []
  const record = (value: string) => {
    if (value && !escapes.includes(value)) escapes.push(value)
  }
  let cwd = path.resolve(scope.root)
  for (const segment of commandSegments(command)) {
    const words = commandWords(segment)
    const name = words[0]
    if (!name) continue
    if (CD_COMMANDS.has(name)) {
      // A bare `cd` goes to $HOME and `cd -` to the previous directory; neither
      // target is inside a worktree confinement.
      const target = words[1]
      if (!target || target === "-") {
        record(target ? `${name} ${target}` : name)
        continue
      }
      const resolved = path.resolve(cwd, target)
      if (!inside(confinement, resolved)) {
        record(target)
        continue
      }
      cwd = resolved
      continue
    }
    // A global git config lives outside the repository entirely (~/.gitconfig,
    // /etc/gitconfig): no worktree contains it, so a subagent naming it is an
    // escape even though no argument is an absolute path.
    if (name === "git" && words[1] === "config") {
      const flag = words.find((word) => word === "--global" || word === "--system")
      if (flag) record(`git config ${flag}`)
    }
    for (const target of new Set([...absoluteTargets(words), ...redirectTargets(segment)])) {
      const expanded = target.startsWith("~/") ? path.join(os.homedir(), target.slice(2)) : target
      if (!path.isAbsolute(expanded)) continue
      if (DEVICE_SINKS.has(expanded)) continue
      const resolved = path.resolve(cwd, expanded)
      if (insideTempArea(resolved, confinement)) continue
      if (!inside(confinement, resolved)) record(target)
    }
  }
  return escapes
}

// ── Drift ──────────────────────────────────────────────────────────────────

export interface TrunkFingerprint {
  head: string
  tree: string
  status: string
}

export function captureTrunk(root: string): TrunkFingerprint {
  return {
    head: git(root, ["rev-parse", "HEAD"]) ?? "",
    tree: git(root, ["rev-parse", "HEAD^{tree}"]) ?? "",
    // Not trimmed: porcelain keeps a leading space for an unstaged change, and
    // trimming it would shift every path by one character.
    status: gitRaw(root, ["status", "--porcelain", "--untracked-files=all"])?.trimEnd() ?? "",
  }
}

export type DriftResult = { ok: true } | { ok: false; files: string[]; head: string; since: string }

function statusPaths(status: string): string[] {
  const out: string[] = []
  for (const raw of status.split("\n")) {
    const line = raw.trimEnd()
    if (!line.trim()) continue
    let file = line.slice(3).trim()
    const arrow = file.indexOf(" -> ")
    if (arrow >= 0) {
      out.push(unquote(file.slice(0, arrow).trim()))
      file = file.slice(arrow + 4).trim()
    }
    if (file) out.push(unquote(file))
  }
  return out
}

function unquote(value: string): string {
  const text = value.trim()
  if (text.startsWith('"') && text.endsWith('"')) {
    try {
      return JSON.parse(text) as string
    } catch {
      return text.slice(1, -1)
    }
  }
  return text
}

/**
 * Fail a merge when the trunk changed since the last observed point outside
 * the roadmap metadata paths. Own merges are observed with `noteTrunk`, so a
 * false positive means a foreign process wrote the trunk.
 */
export function assertTrunkStable(root: string, allowed: (file: string) => boolean = isRoadmapWritePath): DriftResult {
  if (!current || current.key !== lockKey(root)) return { ok: true }
  const now = captureTrunk(root)
  const files = new Set<string>()
  if (current.trunk.head && now.head && current.trunk.head !== now.head) {
    const diff = git(root, ["diff", "--name-only", current.trunk.head, now.head])
    for (const file of diff ? diff.split("\n") : []) if (file.trim()) files.add(file.trim())
    // A HEAD rewrite that did not produce a normal diff still counts as drift.
    if (files.size === 0 && !git(root, ["merge-base", current.trunk.head, now.head])) {
      files.add(`HEAD ${current.trunk.head.slice(0, 12)} -> ${now.head.slice(0, 12)}`)
    }
  }
  for (const file of statusPaths(now.status)) files.add(file)
  const blocked = [...files].filter((file) => !allowed(file))
  if (blocked.length === 0) return { ok: true }
  return { ok: false, files: blocked.sort(), head: now.head, since: current.trunk.head }
}

/** Record the trunk as observed after a legitimate merge/metadata commit. */
export function noteTrunk(root: string): void {
  if (!current || current.key !== lockKey(root)) return
  current.trunk = captureTrunk(root)
}

// ── Tool gate ──────────────────────────────────────────────────────────────

const PATCH_PATHS = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm

function argPaths(args: Record<string, unknown>, directory: string): string[] {
  const out: string[] = []
  const add = (value: unknown) => {
    if (typeof value !== "string" || !value.trim()) return
    out.push(path.resolve(directory, value))
  }
  add(args.filePath)
  add(args.file_path)
  add(args.path)
  for (const field of ["patchText", "patch"]) {
    if (typeof args[field] !== "string") continue
    for (const match of (args[field] as string).matchAll(PATCH_PATHS)) add(match[1])
  }
  // Aider-style SEARCH/REPLACE blocks carry the path on the line before the
  // marker, not in a structured field.
  if (typeof args.blocks === "string") {
    const lines = (args.blocks as string).split("\n")
    for (let i = 1; i < lines.length; i++) {
      if (/^\s*<<<<<<< SEARCH/.test(lines[i])) add(lines[i - 1]?.trim())
    }
  }
  return out
}

const WRITE_TOOLS = new Set(["write", "edit", "apply_patch", "search_replace"])
const READ_ONLY_AGENTS = new Set(["architect", "planner", "reviewer"])

export interface ToolGateInput {
  root: string
  sessionID: string
  tool: string
  args: Record<string, unknown>
  /** The instance directory the tool will run in (trunk or an item worktree). */
  directory: string
}

export interface CommandProof {
  /** The working directory the command will run in, already resolved. */
  root: string
  /** The command line, for the escape analysis. */
  command: string
}

function requireLease(input: ToolGateInput, action: string, paths: string[], proof?: CommandProof): void {
  const key = lockKey(input.root)
  if (!key) return
  // An isolated item worktree is not the trunk: a writer confined to it cannot
  // touch the run's working tree. This is the legal exit for a second instance
  // (and for the run's own subagents that prove their paths). A command tool
  // carries no paths to prove and is handled by the child branch below.
  if (paths.length > 0 && isWorktreeDirectory(input.root, input.directory) && paths.every((file) => inside(input.directory, file))) {
    return
  }
  const held = current && current.key === key ? current : undefined
  if (!held) {
    const live = peek(input.root)
    if (!live.held) return
    throw new WorkspaceLocked(live.owner, action)
  }
  if (input.sessionID === held.owner.sessionID) return
  const childDir = held.children.get(input.sessionID)
  if (childDir) {
    // A subagent may only write what the gate can prove is inside its item
    // worktree. A write tool carries paths; a command tool carries a working
    // directory and a command line instead, so both are proved: the isolation
    // root must be inside the worktree, and no absolute argument (nor a `cd`)
    // may resolve outside it. A command whose target cannot be read — `..`,
    // `$VAR`, a subshell — stays residual risk caught by `assertTrunkStable`
    // at merge. Refusing every mutating command instead would break the
    // worktree protocol itself: tests, builds and commits all run through it.
    if (!proof) {
      throw new WorkspaceLocked(
        held.owner,
        `${action} from a subagent without a provable path inside its item worktree (${childDir})`,
      )
    }
    if (!inside(childDir, proof.root)) {
      throw new WorkspaceLocked(
        held.owner,
        `${action} from a subagent outside its item worktree (${childDir}): ${proof.root}`,
      )
    }
    const escapes = commandEscapes(proof.command, { root: proof.root, confinement: childDir })
    if (escapes.length > 0) {
      throw new WorkspaceLocked(
        held.owner,
        `${action} from a subagent escapes its item worktree (${childDir}): ${escapes.join(", ")}`,
      )
    }
    return
  }
  throw new WorkspaceLocked(held.owner, action)
}

/**
 * The working directory a command tool will actually run in: the instance
 * directory, or the `workdir` argument resolved against it.
 */
function commandRoot(input: ToolGateInput): string {
  const workdir = typeof input.args.workdir === "string" ? input.args.workdir.trim() : ""
  return workdir ? path.resolve(input.directory, workdir) : path.resolve(input.directory)
}

/** The machine gate every mutating tool goes through. */
export function assertToolAllowed(input: ToolGateInput): void {
  const tool = input.tool
  if (tool === "bash") {
    const command = typeof input.args.command === "string" ? input.args.command : ""
    if (isReadOnlyCommand(command)) return
    requireLease(input, "bash command", [], { root: commandRoot(input), command })
    return
  }
  if (tool === "background_process") {
    // `start` launches an arbitrary command that outlives the call, so it can
    // never be proven read-only from its command line: it takes the same rule
    // as a mutating bash command. The other actions only inspect or signal a
    // process this session already owns.
    if (input.args.action !== "start") return
    const command = typeof input.args.command === "string" ? input.args.command : ""
    if (!command.trim()) return
    requireLease(input, "background_process start", [], { root: commandRoot(input), command })
    return
  }
  if (tool === "task") {
    // Without a lease there is no run to confine: a task directory keeps its
    // ordinary meaning.
    const live = peek(input.root)
    if (!heldByThisProcess(input.root) && !live.held) return
    const directory = typeof input.args.directory === "string" ? input.args.directory : undefined
    const agentName = typeof input.args.subagent_type === "string" ? input.args.subagent_type : ""
    const absolute = directory ? path.resolve(input.directory, directory) : undefined
    if (absolute && !isWorktreeDirectory(input.root, absolute)) {
      throw new WorkspaceLocked(
        current?.owner ?? live.owner,
        `subagent directory is not a task worktree: ${absolute} (expected under ${path.join(input.root, WORKTREE_REL)})`,
      )
    }
    if (absolute) {
      requireLease(input, "subagent spawn", [absolute])
      return
    }
    if (READ_ONLY_AGENTS.has(agentName)) return
    // Resuming a session this run already placed in an item worktree is not a
    // spawn in the trunk: the work continues where it was recorded. Refusing it
    // broke the documented "resume the SAME worker with task_id" protocol — the
    // conductor retried a watchdog-cancelled worker and got no way to name the
    // directory it never had to repeat before (2026-11-12, DOC-03/SEC-01).
    // The directory comes from the live registration, or from the durable item
    // record after a process restart.
    const taskID = typeof input.args.task_id === "string" ? input.args.task_id.trim() : ""
    if (taskID) {
      const resumed = subagentDirectory(taskID) ?? directoryForSession(input.root, taskID)
      if (resumed && isWorktreeDirectory(input.root, resumed)) {
        if (!fs.existsSync(resumed)) {
          throw new WorkspaceLocked(
            current?.owner ?? live.owner,
            `resume ${taskID} points at a task worktree that no longer exists: ${resumed} (start the item again)`,
          )
        }
        requireLease(input, "subagent resume", [resumed])
        return
      }
      if (resumed) {
        throw new WorkspaceLocked(
          current?.owner ?? live.owner,
          `resume ${taskID} is not a task worktree: ${resumed} (pass directory explicitly)`,
        )
      }
    }
    // A writing subagent starting in the trunk would write where the conductor
    // did not put it. Refuse the call and name the argument that fixes it.
    const expected = path.join(WORKTREE_REL, "<item>")
    throw new WorkspaceLocked(
      current?.owner ?? live.owner,
      taskID
        ? `worker "${agentName}" resumed without a directory and ${taskID} is not on record (pass directory: "${expected}")`
        : `worker "${agentName}" spawned without a directory (a leased run must place it in an item worktree; pass directory: "${expected}")`,
    )
  }
  if (tool === "worktree") {
    if (input.args.action === "status") return
    requireLease(input, `worktree ${String(input.args.action ?? "")}`, [])
    return
  }
  if (tool === "completion_audit") {
    requireLease(input, "completion_audit", [])
    return
  }
  if (WRITE_TOOLS.has(tool)) {
    requireLease(input, tool, argPaths(input.args, input.directory))
  }
}

/** Human/CLI entry point for the agent-facing backlog import. */
export function assertCommandAllowed(root: string, action: string): void {
  // The holder may import through its own process (the toolbar RPC); only a
  // foreign lease refuses.
  if (heldByThisProcess(root)) return
  const live = peek(root)
  if (!live.held) return
  throw new WorkspaceLocked(live.owner, action)
}

// ── Force unlock ───────────────────────────────────────────────────────────

export type ForceUnlockResult =
  | { ok: true; stopped: "local" | "signal" | "none"; owner?: WorkspaceOwner }
  | { ok: false; error: string; owner?: WorkspaceOwner }

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      clearTimeout(timer)
      resolve()
    }, ms)
  })
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const stop = Date.now() + timeoutMs
  while (Date.now() <= stop) {
    if (!pidAlive(pid)) return true
    await delay(50)
  }
  return !pidAlive(pid)
}

/** Executables that are the harness product, not an arbitrary run owner. */
const HARNESS_EXECUTABLES = new Set(["nocowboy", "no-cowboy", "harness"])

/**
 * Whether `pid` is a live harness product (the TUI/server the supervisor
 * restarts). For that process SIGTERM is not "stop this run": the CLI treats it
 * as a graceful restart, so signalling it tears down the whole turn — every
 * running tool and subagent — and relabels their parts "Interrupted by a
 * restart" (2026-11-12, PM4 roadmap run killed by an unlock).
 */
/** A development checkout runs the product as `<runtime> ./src/index.ts`. */
const HARNESS_ENTRY = /(?:^|\/)(?:nocowboy|opencode)\/src\/index\.ts$/

function isHarnessProduct(pid: number): boolean {
  try {
    const exe = fs.readlinkSync(`/proc/${pid}/exe`)
    if (HARNESS_EXECUTABLES.has(path.basename(exe))) return true
  } catch {
    // Not Linux, or the process is gone: fall through to the command line.
  }
  let argv: string[]
  try {
    argv = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")
  } catch {
    return false
  }
  if (HARNESS_EXECUTABLES.has(path.basename(argv[0] ?? ""))) return true
  // `bun run ./src/index.ts` from packages/opencode: the entry is relative, so
  // the working directory names the package. Refusing to signal a live dev
  // instance is the safe direction; an explicit kill still works.
  const entry = HARNESS_ENTRY.test((argv[1] ?? "").replace(/\\/g, "/"))
  if (!entry) return false
  try {
    return path.basename(fs.readlinkSync(`/proc/${pid}/cwd`)) === "opencode"
  } catch {
    return true
  }
}

export interface UnlockSeams {
  /** Test seam: the signal sender. */
  kill?: (pid: number, signal: NodeJS.Signals) => void
  /** Test seam: harness-product detection. */
  isHarnessProduct?: (pid: number) => boolean
}

/**
 * Stop the run first, then release the lock. Two writers stay impossible: the
 * lock is only removed after its owner is gone (or after this process stopped
 * its own run). A live foreign owner is signalled, never silently evicted —
 * unless that owner is a harness product, which would restart instead of stop.
 */
export async function forceUnlock(
  root: string,
  stopLocal?: (owner: WorkspaceOwner) => void | Promise<void>,
  seams: UnlockSeams = {},
): Promise<ForceUnlockResult> {
  const live = await status(root)
  if (!live.held) {
    clearOwner(root)
    return { ok: true, stopped: "none" }
  }
  if (live.ours) {
    const owner = current?.owner ?? live.owner
    if (owner) await stopLocal?.(owner)
    await release(root)
    return { ok: true, stopped: "local", ...(owner ? { owner } : {}) }
  }
  const owner = live.owner
  if (!owner) {
    return { ok: false, error: "The lock is held but its owner metadata is unreadable; restart the harness rather than guessing." }
  }
  if (owner.host && owner.host !== os.hostname()) {
    return {
      ok: false,
      owner,
      error: `The run is owned by pid ${owner.pid} on another host (${owner.host}); force unlock there.`,
    }
  }
  if (pidAlive(owner.pid)) {
    const isHarness = (pid: number): boolean => {
      if (seams.isHarnessProduct) return seams.isHarnessProduct(pid)
      return isHarnessProduct(pid)
    }
    if (isHarness(owner.pid)) {
      return {
        ok: false,
        owner,
        error:
          `the run owner (pid ${owner.pid}) is a live harness instance; SIGTERM would restart it and interrupt its work. ` +
          `Stop the run from its own session, or terminate the process explicitly if it is truly abandoned.`,
      }
    }
    // Stopping the run IS the unlock precondition: the signal terminates the
    // owner, its flock heartbeat stops, and only then is the lock reclaimed.
    const kill = seams.kill ?? process.kill
    try {
      kill(owner.pid, "SIGTERM")
    } catch (error) {
      return { ok: false, owner, error: `failed to signal the run owner (pid ${owner.pid}): ${String(error)}` }
    }
    const gone = await waitForExit(owner.pid, 5_000)
    if (!gone) {
      return { ok: false, owner, error: `the run owner (pid ${owner.pid}) is still alive after SIGTERM; refusing to release a live lease.` }
    }
    const key = lockKey(root)
    if (!key) return { ok: false, owner, error: "not a git repository" }
    const lease = await Flock.tryAcquire(key, { staleMs: staleMs() })
    if (!lease) {
      return { ok: false, owner, error: "the owner process exited but the lock is still held by another contender." }
    }
    await lease.release()
    clearOwner(root)
    log.info("workspace lease force-unlocked after signalling the owner", { pid: owner.pid })
    return { ok: true, stopped: "signal", owner }
  }
  // The owner is already dead: reclaim the stale lock and drop its metadata.
  const key = lockKey(root)
  if (!key) return { ok: false, owner, error: "not a git repository" }
  const lease = await Flock.tryAcquire(key, { staleMs: staleMs() })
  if (!lease) return { ok: false, owner, error: "the lock was re-acquired by another process while unlocking." }
  await lease.release()
  clearOwner(root)
  return { ok: true, stopped: "none", owner }
}

/** Test seam: forget in-process state without touching the filesystem. */
export function resetForTests(): void {
  current = undefined
  commonDirs.clear()
}
