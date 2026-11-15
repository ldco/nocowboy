// Completion audit — the whole-roadmap functional audit.
//
// Merge gate (merge integrity) is cheap and lives inside worktree finish. This
// one is expensive and must see the merged trunk after the stage was marked
// done: it runs the project's full roadmap verifier, which executes the verify
// directives of every done feature. The harness calls it automatically when an
// audit is due and no stage is in progress; the completion_audit tool exposes the
// same runner for manual re-runs and status.

import { createHash } from "node:crypto"
import * as Log from "@nocowboy/core/util/log"
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Global } from "@nocowboy/core/global"
import { sharedHeavyGovernor } from "@/nocowboy/governor/heavy"
import { Autopilot } from "@/nocowboy/session/autopilot"
import { recordAuditOutcome } from "./metrics"
import {
  loadReviewQuality,
  openReviewQualityTicket,
  recordEscapedDefect,
  renderReviewQuality,
  summarizeReviewQuality,
  type QualityTicketResult,
  type ReviewQualitySummary,
} from "./review-quality"
import {
  archiveTerminalFeatures,
  attachRemediation,
  markEscalatedInRoadmap,
  batchEvidenceGate,
  normalizeUnreviewedDone,
  readRoadmapMerged,
  reopenFeatures,
  settleReviews,
  type ReviewAudit,
  type RoadmapFeature,
} from "@/nocowboy/roadmap/archive"
import { escalatedAtOf, escalationPendingOf, type EscalationPending, parseFailureBlocks, planRemediation, remediationOf, type FailedDirective } from "@/nocowboy/roadmap/remediation"
import { compileVerify, hasRunnableVerify } from "@/nocowboy/roadmap/verify"
import {
  computeAuditScope,
  countDirectives,
  depsOf,
  idOf as scopeId,
  resolveAuditMode,
  statusOf,
  type AuditMode,
  type AuditScope,
  type ScopeFeature,
} from "@/nocowboy/roadmap/audit-scope"
import { guardPromotionMode, requestedMode } from "@/nocowboy/roadmap/promotion-gate"
import { regenerateRoadmapDocs } from "@/nocowboy/roadmap/docs-regen"
import * as TaskWorktree from "@/nocowboy/roadmap/task-worktree"
import { MERGED_STATUS, normalizeStatus } from "@/nocowboy/roadmap/status"
import { verifyMergeArtifact } from "@/nocowboy/roadmap/merge-artifact"
import { FOREIGN_SECTION_WAIT_MS, withTrunkLock } from "@/nocowboy/roadmap/trunk-lock"
import {
  GoalService,
  auditAttemptNeeded,
  auditPending,
  nextInterruptedStreak,
  type Goal,
} from "@/nocowboy/session/goal"
import {
  effectiveLast,
  escalationNeeded,
  latestAttempt,
  markAttemptEscalated,
  readAuditAttempts,
  recordAuditAttempt,
  type AuditAttempt,
  type AuditLast,
  type AuditState,
} from "@/nocowboy/roadmap/audit-attempts"
import { BuildIdentity } from "@/nocowboy/build-identity"
import { callTool } from "@/nocowboy/nutausik-client"
import { emptyTokens } from "@/nocowboy/phase-cost"
import { recordPhase } from "@/nocowboy/phase-cost-store"
import * as FullAudit from "@/nocowboy/audit/full-report" // nocowboy_change - full audit report after the run
import { closeLinkedTask, reopenLinkedTask } from "@/nocowboy/roadmap/task-link"

const log = Log.create({ service: "roadmap.audit" })

/**
 * Cost counters for one audit. Scope size / directives / duration / the
 * project-wide run count make the price of a dependency boundary measurable
 * instead of anecdotal.
 */
export interface AuditMetricsSnapshot {
  scopeSize: number
  directives: number
  durationMs: number
  /** All audits recorded for this project root, including this one. */
  runs: number
  fullRuns: number
  scopedRuns: number
  /** Completion audits: scoped scope, but they promote. */
  completionRuns: number
}

export interface AuditSkippedDirective {
  id: string
  directive: string
  reason: string
}

export interface AuditRun {
  /** The verifier exited 0. */
  ok: boolean
  /** Why the audit could not be started (no roadmap, no command). */
  error?: string
  /** Full completion sweep or scoped dependency-boundary check. */
  mode?: AuditMode
  /** Reviewer precision and the escaped defects found in this run. */
  reviewQuality?: ReviewQualitySummary
  /** The durable backlog record opened when precision fell below threshold. */
  qualityTicket?: QualityTicketResult
  /** The deterministic set of features this verdict covered. */
  scope?: AuditScope
  /** Cost of this run (see `AuditMetricsSnapshot`). */
  metrics?: AuditMetricsSnapshot
  /** Directives that could not be executed, listed instead of hidden. */
  skipped?: AuditSkippedDirective[]
  command?: string
  head: string
  done: number
  total: number
  inProgress: string[]
  exitCode?: number
  timedOut?: boolean
  /** The verifier never reached a verdict (cancel/timeout/SIGKILL). */
  interrupted?: boolean
  /** Why the attempt was interrupted: cancel signal, timeout, or exit signal. */
  interruptedReason?: string
  /**
   * A wave stopped before draining its scope (budget or wave limit). The work it
   * did is durable; the next run resumes from the remaining merged rows.
   */
  partial?: boolean
  /** How far a completion wave got (see `runCompletionWave`). */
  wave?: { processed: number; remaining: number; promoted: string[]; returned: string[] }
  output: string
  durationMs: number
  /** In-review items the passing audit promoted to done. */
  promoted: string[]
  /** Merged items the failing audit returned to rework (they stay `merged`). */
  returned: string[]
  /** Merged items the audit accepted but could not promote (no batch evidence). */
  held?: string[]
  /** Done features the failing audit re-opened for a fix (self-heal). */
  reopened?: string[]
  /** Non-fatal problems while persisting the review result. */
  warnings: string[]
  /** Another audit for this project root holds the single-flight lock. */
  busy?: boolean
  /** The full code audit (`audit project-audit`) run as part of completion-audit, when adopted. */
  codeAudit?: { command: string; ok: boolean; exitCode: number }
  /** Automatic `docs/audit/<date>-completion-audit.md` artifact written after the run. */
  fullReport?: { ok: boolean; path?: string; error?: string }
}

/**
 * Feature ids the project verifier reported as failing (`FAIL <id>` lines).
 * The verifier contract exists so the audit can turn a failure into work
 * instead of blindly re-bouncing every merged item.
 */
export function parseFailedIds(output: string): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const line of output.split("\n")) {
    const match = line.match(/^\s*FAIL\s+(\S+)/)
    if (!match?.[1] || seen.has(match[1])) continue
    seen.add(match[1])
    ids.push(match[1])
  }
  return ids
}

/** FAIL lines from stdout first, then the combined output as a fallback. */
function scanFailedIds(stdout: string, output: string): string[] {
  const fromStdout = parseFailedIds(stdout)
  return fromStdout.length > 0 ? fromStdout : parseFailedIds(output)
}

/**
 * Resolve the whole-roadmap verifier for this checkout.
 *
 * Two tiers, because the two moments have different jobs:
 * - `active` is the frequent pre-flight: verify only the plan that is about to
 *   be promoted (the verifier's `--changed` contract reads docs/roadmap.json and
 *   checks only the completed features there). It must be fast — the pre-flight
 *   runs before dispatching work, and re-checking the finished archive blocks
 *   the session for minutes.
 * - `all` is the completion audit: the full regression sweep over the active
 *   plan AND the finished archive, run when the roadmap is actually finishing.
 */
export function resolveAuditCommand(
  root: string,
  explicit?: string,
  scope: "active" | "all" = "all",
): string | undefined {
  const given = explicit?.trim()
  if (given) return given
  if (existsSync(path.join(root, "scripts", "verify-roadmap.ts"))) {
    return scope === "active" ? "bun run scripts/verify-roadmap.ts --changed" : "bun run scripts/verify-roadmap.ts --all"
  }
  for (const name of ["opencode", "nocowboy"]) {
    if (existsSync(path.join(root, "packages", name, "src", "index.ts"))) {
      return `bun run --cwd packages/${name} src/index.ts roadmap verify`
    }
  }
  return undefined
}

/**
 * The full code audit, when this checkout ships the portable CI entry point.
 *
 * Completion audit has two halves and needs both: the roadmap verifier proves the
 * planned features still work, and `audit project-audit` proves the *codebase* has not
 * grown a new confirmed finding. Without the second half a merge could regress
 * the audit while every feature's own verify directive still passes.
 */
export function resolveFullAuditCommand(root: string): string | undefined {
  if (existsSync(path.join(root, "scripts", "audit-ci.ts"))) return "bun run scripts/audit-ci.ts --full"
  return undefined
}

export function readRoadmapFile(root: string): { json: unknown; error?: string } {
  // Active + finished: the audit checks every done feature, archived or not.
  const merged = readRoadmapMerged(root)
  if (merged.error) return { json: undefined, error: merged.error }
  return { json: merged.data }
}

export function summarize(root: string):
  | { ok: true; summary: Autopilot.RoadmapSummary }
  | { ok: false; error: string } {
  const roadmap = readRoadmapFile(root)
  if (roadmap.error) return { ok: false, error: `no readable docs/roadmap.json in ${root}: ${roadmap.error}` }
  const summary = Autopilot.roadmapSummaryFrom(roadmap.json)
  if (!summary.hasFeatures) return { ok: false, error: `docs/roadmap.json in ${root} has no features to audit` }
  return { ok: true, summary }
}

export function tail(text: string, lines: number): string {
  const all = text.trimEnd().split("\n")
  return all.slice(-lines).join("\n")
}

/** True when `sha` is an ancestor of the repo's HEAD (i.e. its code is in the trunk). */
function commitInTrunk(root: string, sha: string): boolean {
  const result = Bun.spawnSync(["git", "merge-base", "--is-ancestor", sha, "HEAD"], { killSignal: "SIGKILL", timeout: 60_000,
    cwd: root,
    stdout: "ignore",
    stderr: "ignore",
  })
  return result.exitCode === 0
}

export function head(root: string): string {
  const result = Bun.spawnSync(["git", "rev-parse", "HEAD"], { killSignal: "SIGKILL", timeout: 60_000, cwd: root, stdout: "pipe", stderr: "pipe" })
  return result.exitCode === 0 ? new TextDecoder().decode(result.stdout).trim() : ""
}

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
function acquireAuditLock(
  root: string,
): { acquired: true; path: string } | { acquired: false; pid?: number } {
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
function reapStaleAuditLocks(): void {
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

function emptyRun(mode: AuditMode = "full"): AuditRun {
  return {
    ok: false,
    mode,
    scope: { mode, features: [], mergedSinceLast: [], dependents: [], reason: "the audit did not run" },
    metrics: {
      scopeSize: 0,
      directives: 0,
      durationMs: 0,
      runs: 0,
      fullRuns: 0,
      scopedRuns: 0,
      completionRuns: 0,
    },
    skipped: [],
    head: "",
    done: 0,
    total: 0,
    inProgress: [],
    output: "",
    durationMs: 0,
    promoted: [],
    returned: [],
    warnings: [],
  }
}

/**
 * Durable per-project audit counters. They are written to the harness data
 * directory (never into the repo), so a boundary's cost can be compared across
 * runs without dirtying the trunk.
 */
export interface AuditMetricTotals {
  runs: number
  fullRuns: number
  scopedRuns: number
  completionRuns: number
  totalDurationMs: number
  updatedAt: string
}

export function auditMetricsDir(): string {
  return process.env["NOCOWBOY_AUDIT_METRICS_DIR"] ?? path.join(Global.Path.data, "roadmap-audit-metrics")
}

function auditMetricsPath(root: string): string {
  return path.join(auditMetricsDir(), `${createHash("sha1").update(root).digest("hex").slice(0, 16)}.json`)
}

export function readAuditMetrics(root: string): AuditMetricTotals | undefined {
  try {
    const parsed = JSON.parse(readFileSync(auditMetricsPath(root), "utf8")) as Partial<AuditMetricTotals>
    const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0)
    return {
      runs: num(parsed.runs),
      fullRuns: num(parsed.fullRuns),
      scopedRuns: num(parsed.scopedRuns),
      completionRuns: num(parsed.completionRuns),
      totalDurationMs: num(parsed.totalDurationMs),
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    }
  } catch {
    return undefined
  }
}

function recordAuditMetrics(
  root: string,
  input: { mode: AuditMode; scopeSize: number; directives: number; durationMs: number },
): AuditMetricsSnapshot {
  const previous = readAuditMetrics(root) ?? {
    runs: 0,
    fullRuns: 0,
    scopedRuns: 0,
    completionRuns: 0,
    totalDurationMs: 0,
    updatedAt: "",
  }
  const totals: AuditMetricTotals = {
    runs: previous.runs + 1,
    fullRuns: previous.fullRuns + (input.mode === "full" ? 1 : 0),
    scopedRuns: previous.scopedRuns + (input.mode === "scoped" ? 1 : 0),
    completionRuns: previous.completionRuns + (input.mode === "completion" ? 1 : 0),
    totalDurationMs: previous.totalDurationMs + Math.max(0, input.durationMs),
    updatedAt: new Date().toISOString(),
  }
  try {
    mkdirSync(auditMetricsDir(), { recursive: true })
    writeFileSync(auditMetricsPath(root), JSON.stringify(totals))
  } catch {
    // Metrics are observability, never a reason to fail an audit.
  }
  return {
    scopeSize: input.scopeSize,
    directives: input.directives,
    durationMs: input.durationMs,
    runs: totals.runs,
    fullRuns: totals.fullRuns,
    scopedRuns: totals.scopedRuns,
    completionRuns: totals.completionRuns,
  }
}

/**
 * Hard ceiling for one verifier run. Ten minutes, not thirty: a verifier that
 * has not reached a verdict in ten minutes is stuck (the whole active plan plus
 * archive is 321 features / 925 directives on this repo, and that run was the
 * one users watched for >4 minutes with no end in sight). A slower project can
 * raise it explicitly with NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS (max 60 min).
 */
export function auditTimeoutMs(): number {
  const raw = Number(process.env["NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS"])
  return Number.isFinite(raw) && raw >= 1000 ? Math.min(raw, 60 * 60 * 1000) : 10 * 60 * 1000
}


function killTree(proc: { pid: number; kill: () => void }) {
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
const liveVerifiers = new Set<{ pid: number; kill: () => void }>()
let verifierReaperInstalled = false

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
  return (
    process.env["NOCOWBOY_VERIFIER_REGISTRY_DIR"] ?? path.join(Global.Path.data, "roadmap-verifiers")
  )
}

/** Field 22 of `/proc/<pid>/stat`, or undefined when the process is gone. */
export function readProcStartTime(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    // Field 2 (comm) may contain spaces and parens; fields after the LAST ")"
    // start at field 3 (state), so field 22 is index 19 of that slice.
    const close = stat.lastIndexOf(")")
    if (close < 0) return undefined
    const fields = stat.slice(close + 2).trim().split(/\s+/)
    const starttime = fields[19]
    return starttime && /^\d+$/.test(starttime) ? starttime : undefined
  } catch {
    return undefined
  }
}

function procAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException)?.code === "EPERM"
  }
}

function removeRegistryFile(file: string) {
  try {
    rmSync(file, { force: true })
  } catch {
    // Already gone.
  }
}

function readVerifierRecord(file: string): VerifierRecord | undefined {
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

function registerVerifier(proc: { pid: number }, command: string, root: string): VerifierRecord | undefined {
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

function unregisterVerifier(pgid: number | undefined) {
  if (pgid === undefined) return
  removeRegistryFile(path.join(verifierRegistryDir(), `${pgid}.json`))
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
  const dir = verifierRegistryDir()
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return 0
  }
  let reaped = 0
  for (const name of names) {
    if (!name.endsWith(".json")) continue
    const file = path.join(dir, name)
    const record = readVerifierRecord(file)
    if (!record) {
      removeRegistryFile(file)
      continue
    }
    // This process owns the entry: the verifier is live or already reaped here.
    if (record.appPid === process.pid) continue
    // The owning app is alive, so it remains responsible for its verifier.
    if (procAlive(record.appPid)) continue
    const starttime = readProcStartTime(record.pgid)
    // Group already gone (no /proc entry) or the pgid was reused (different
    // start time): drop the entry without killing anything.
    if (!starttime || starttime !== record.starttime) {
      removeRegistryFile(file)
      continue
    }
    try {
      process.kill(-record.pgid, "SIGTERM")
    } catch {
      removeRegistryFile(file)
      continue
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
    reaped++
  }
  return reaped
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
  const dir = verifierRegistryDir()
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return stopped
  }
  const owned: Array<{ file: string; record: VerifierRecord }> = []
  for (const name of names) {
    if (!name.endsWith(".json")) continue
    const file = path.join(dir, name)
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

function installVerifierReaper() {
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

/** The abort reason as text, so an interrupted audit can name its cause. */
function abortReason(signal: AbortSignal | undefined): string {
  const reason: unknown = signal?.reason
  if (typeof reason === "string" && reason.trim().length > 0) return reason
  if (reason instanceof Error && reason.message) return reason.message
  return "cancelled"
}

async function runVerifier(input: {
  root: string
  command: string
  timeoutMs: number
  signal?: AbortSignal
  /** Streams verifier output as it arrives, so a long audit is never silent. */
  onOutput?: (chunk: string) => void
}): Promise<{
  ok: boolean
  code: number
  timedOut: boolean
  cancelled: boolean
  /** Why this run produced no verdict (cancel signal, timeout, or exit signal). */
  cancelReason: string
  /** stdout and stderr separately: stderr is not a verdict (see `run`). */
  stdout: string
  stderr: string
  /** Combined stdout + stderr, kept for display and back-compat. */
  output: string
  durationMs: number
}> {
  const started = Date.now()
  const shell = process.platform === "win32" ? ["cmd", "/c", input.command] : ["bash", "-lc", input.command]
  if (input.signal?.aborted) {
    return {
      ok: false,
      code: 1,
      timedOut: false,
      cancelled: true,
      cancelReason: abortReason(input.signal),
      stdout: "",
      stderr: "",
      output: "cancelled before start",
      durationMs: 0,
    }
  }
  // Audit verifiers are heavy: they must share the global heavy-command slots
  // with tests and typechecks instead of adding one more saturating process.
  const permit = await sharedHeavyGovernor().acquire({
    command: input.command,
    ...(input.signal ? { signal: input.signal } : {}),
  })
  try {
  installVerifierReaper()
  const proc = Bun.spawn(shell, {
    cwd: input.root,
    stdout: "pipe",
    stderr: "pipe",
    detached: process.platform !== "win32",
  })
  liveVerifiers.add(proc)
  // Register the group on disk so a process that dies without running a
  // handler (SIGKILL, hard restart) leaves a reapable record behind.
  const record = registerVerifier(proc, input.command, input.root)
  let timedOut = false
  let cancelled = false
  // The reason is carried out of the run: "the audit was interrupted" without a
  // cause is what made the PM4 spin indistinguishable from a hang.
  let cancelReason = ""
  const stop = () => {
    killTree(proc)
  }
  const timer = setTimeout(() => {
    timedOut = true
    cancelReason = `timeout after ${input.timeoutMs}ms`
    stop()
  }, input.timeoutMs)
  const onAbort = () => {
    cancelled = true
    cancelReason = abortReason(input.signal)
    stop()
  }
  input.signal?.addEventListener("abort", onAbort, { once: true })
  // Read both pipes as they fill instead of buffering until exit: the roadmap
  // verifier can run for many minutes, and a silent tool row is indistinguishable
  // from a hang (the 2026-11-04 incident).
  let stdout = ""
  let stderr = ""
  const read = async (stream: ReadableStream<Uint8Array> | undefined, name: "stdout" | "stderr") => {
    if (!stream) return
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = decoder.decode(value, { stream: true })
        if (!chunk) continue
        if (name === "stdout") stdout += chunk
        else stderr += chunk
        try {
          input.onOutput?.(chunk)
        } catch {
          // A UI callback must never break the audit.
        }
      }
    } catch {
      // A killed child closes its pipes abruptly; expected on timeout/cancel.
    }
  }
  const [code] = await Promise.all([
    proc.exited,
    read(proc.stdout as ReadableStream<Uint8Array> | undefined, "stdout"),
    read(proc.stderr as ReadableStream<Uint8Array> | undefined, "stderr"),
  ]).finally(() => {
    liveVerifiers.delete(proc)
    unregisterVerifier(record?.pgid)
  })
  clearTimeout(timer)
  input.signal?.removeEventListener("abort", onAbort)
  // 128+n is a signal kill: the shell reports the signal, not a verdict.
  if (!cancelReason && code > 128 && code <= 192) cancelReason = `signal ${code - 128}`
  return {
    ok: code === 0 && !timedOut && !cancelled,
    code,
    timedOut,
    cancelled,
    cancelReason,
    stdout,
    stderr,
    output: `${stdout}\n${stderr}`.trim(),
    durationMs: Date.now() - started,
  }
  } finally {
    permit.release()
  }
}

interface InReviewFailure {
  id: string
  text: string
  /** The directive that failed, so a repair plan can name it. */
  directive?: string
}

/** Render one raw verify directive for a human-readable skipped list. */
export function describeDirective(entry: unknown): string {
  if (typeof entry === "string") return entry
  if (!entry || typeof entry !== "object") return JSON.stringify(entry)
  const value = entry as { type?: unknown; path?: unknown; pattern?: unknown; command?: unknown; target?: unknown }
  const parts = [value.type, value.path, value.pattern, value.command, value.target].filter(
    (part): part is string => typeof part === "string" && part.length > 0,
  )
  return parts.length > 0 ? parts.join(":") : JSON.stringify(entry)
}

/**
 * The proof of the features an audit could not use, listed explicitly instead
 * of silently skipped. Refusals (`in_progress`/`in_review`) and scoped audits
 * both render this list, so a PASS can never imply coverage it did not have.
 */
export function describeSkippedDirectives(features: unknown, ids: readonly string[]): string[] {
  const wanted = new Set(ids)
  const rows = Array.isArray(features) ? features : []
  const lines: string[] = []
  for (const feature of rows) {
    const id = scopeId(feature)
    if (!id || !wanted.has(id)) continue
    const verify = (feature as { verify?: unknown })?.verify
    if (!Array.isArray(verify) || verify.length === 0) {
      lines.push(`- ${id}: no verify directives`)
      continue
    }
    for (const entry of verify) lines.push(`- ${id}: ${describeDirective(entry)}`)
  }
  return lines
}

/** The result of verifying one feature's own proof in the trunk. */
interface VerifyFeatureResult {
  id: string
  failures: InReviewFailure[]
  skipped: AuditSkippedDirective[]
  directives: number
  timedOut: boolean
  cancelled: boolean
  cancelReason?: string
}

/**
 * Run the verify directives of ONE feature in the trunk.
 *
 * `verifyFeatureDirectives` is the thin loop over this; the completion wave
 * calls it per feature so a promotion can be settled (and written to disk)
 * before the next feature starts. Cancellation is never a failure of the
 * feature: it returns `cancelled` with the reason and adds no failure.
 */
async function verifyFeature(input: {
  root: string
  feature: any
  timeoutMs: number
  signal?: AbortSignal
  onProgress?: (line: string) => void
  /**
   * Identical commands run once per `run()`. A wave verifies many features in
   * one call, and a shared directive (e.g. the project typecheck) must not be
   * paid for N times.
   */
  cache?: Map<string, Awaited<ReturnType<typeof runVerifier>>>
}): Promise<VerifyFeatureResult> {
  const id = scopeId(input.feature) ?? ""
  const status = statusOf(input.feature)
  const result: VerifyFeatureResult = {
    id,
    failures: [],
    skipped: [],
    directives: 0,
    timedOut: false,
    cancelled: false,
  }
  // An abort is not evidence against a feature: stop instead of recording the
  // cancellation as a failed directive.
  if (input.signal?.aborted) {
    return { ...result, cancelled: true, cancelReason: abortReason(input.signal) }
  }
  // A merged item with no runnable proof can never be promoted: "done" would
  // be a status nobody can verify. This is the false-positive gate the
  // 2026-11-06 audit was missing (four merged items had verify: []).
  // Only a real finish merge is gated: `review.merged_sha` is its proof.
  // Legacy `done` rows normalized to merged have no merged_sha and are
  // re-verified by the project verifier instead — gating them would reopen
  // the whole finished archive for missing proofs it never had.
  const mergedSha = (input.feature as { review?: { merged_sha?: unknown } })?.review?.merged_sha
  const realMerge = typeof mergedSha === "string" && mergedSha.length > 0
  if (realMerge && !hasRunnableVerify(input.feature)) {
    result.directives += 1
    result.failures.push({
      id,
      text: [
        `FAIL ${id}`,
        `merged feature "${id}" has no runnable verify directive — add at least one proof (file, grep, test, typecheck or cmd) to docs/roadmap.json before it can be promoted to done`,
      ].join("\n"),
    })
    return result
  }
  // Batch-review evidence is NOT a verify directive: a merge that lacks it is a
  // promotion-evidence gap, not a code failure. It is evaluated by
  // `batchEvidenceGate` and settled as `held` — the row stays `merged` until an
  // explicit waiver, so a metadata gap can never blame the code or start rework.
  const verify = Array.isArray((input.feature as { verify?: unknown })?.verify)
    ? ((input.feature as { verify: unknown[] }).verify)
    : []
  for (const entry of verify) {
    const compiled = compileVerify({ verify: [entry] })
    if (!compiled.ok) {
      result.skipped.push({ id, directive: describeDirective(entry), reason: compiled.error })
      continue
    }
    let failed = false
    for (const command of compiled.commands) {
      result.directives += 1
      input.onProgress?.(`▶ verify ${id}: ${command.cmd}\n`)
      const cached = input.cache?.get(command.cmd)
      const verified =
        cached ??
        (await runVerifier({
          root: input.root,
          command: command.cmd,
          timeoutMs: input.timeoutMs,
          signal: input.signal,
          onOutput: input.onProgress,
        }))
      if (!cached) {
        input.cache?.set(command.cmd, verified)
        recordPhase({ phase: "audit", tokens: emptyTokens(), calls: 1, wallMs: verified.durationMs })
      }
      if (verified.ok) continue
      // A cancelled run, or one killed by a signal (OOM, external kill, exit
      // 128+n), did not produce a verdict. Do not record it as a failure of
      // the feature: the audit would throw away work nobody disproved.
      if (verified.cancelled || (verified.code > 128 && verified.code <= 192)) {
        return {
          ...result,
          cancelled: true,
          cancelReason: verified.cancelReason || `exit ${verified.code}`,
        }
      }
      result.timedOut = result.timedOut || verified.timedOut
      const label = status === "merged" ? "merged feature" : "feature"
      result.failures.push({
        id,
        directive: command.cmd,
        text: [
          `${label} "${id}" failed its verify directive: ${command.cmd}`,
          `exit: ${verified.code}${verified.timedOut ? " (timeout)" : ""}`,
          tail(verified.output, 40),
        ].join("\n"),
      })
      failed = true
      // One failing directive is enough to blame this item; keep checking the
      // other features so the audit returns exactly the broken ones.
      break
    }
    if (failed) break
  }
  return result
}

/**
 * Run the verify directives of the given features in the trunk.
 *
 * This is the only honest source of blame for a merged item: the project
 * verifier usually checks `done` features only, and a verifier that dies mid-run
 * (SIGKILL/OOM, exit 137) never reaches the failing feature at all. The audit
 * never returns an item to `in_progress` without this evidence or a
 * `FAIL <id>` line naming that exact item.
 *
 * Directives that cannot run in-process (`agent`/`overseer`/`reviewer`, or a
 * malformed entry) are not silently dropped: they are returned in `skipped` so
 * the verdict lists what it did not prove.
 */
async function verifyFeatureDirectives(input: {
  root: string
  features: any[]
  timeoutMs: number
  signal?: AbortSignal
  onProgress?: (line: string) => void
}): Promise<{
  failures: InReviewFailure[]
  timedOut: boolean
  cancelled: boolean
  cancelReason?: string
  skipped: AuditSkippedDirective[]
  directives: number
}> {
  const failures: InReviewFailure[] = []
  const skipped: AuditSkippedDirective[] = []
  let timedOut = false
  let directives = 0
  if (input.signal?.aborted) {
    return {
      failures,
      timedOut,
      cancelled: true,
      cancelReason: abortReason(input.signal),
      skipped,
      directives,
    }
  }
  for (const feature of input.features) {
    const one = await verifyFeature({
      root: input.root,
      feature,
      timeoutMs: input.timeoutMs,
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.onProgress ? { onProgress: input.onProgress } : {}),
    })
    failures.push(...one.failures)
    skipped.push(...one.skipped)
    directives += one.directives
    timedOut = timedOut || one.timedOut
    if (one.cancelled) {
      return {
        failures,
        timedOut,
        cancelled: true,
        ...(one.cancelReason ? { cancelReason: one.cancelReason } : {}),
        skipped,
        directives,
      }
    }
  }
  return { failures, timedOut, cancelled: false, skipped, directives }
}

/**
 * Commit only the roadmap metadata an audit touched, so a passing audit leaves
 * the trunk clean instead of relying on the next stage's finish to pick it up.
 * A non-git checkout is not an error: the files were still updated on disk.
 */
function commitReviewMetadata(
  root: string,
  message: string,
): { ok: boolean; committed: boolean; error?: string; warning?: string } {
  const inside = Bun.spawnSync(["git", "rev-parse", "--is-inside-work-tree"], { killSignal: "SIGKILL", timeout: 60_000,
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (inside.exitCode !== 0) return { ok: true, committed: false }
  // The views are generated from the JSON we just wrote; regenerate them into
  // the same commit instead of leaving ROADMAP.md/CHANGELOG.md stale.
  const regen = regenerateRoadmapDocs(root)
  const warning = regen.ok ? undefined : `docs regeneration failed: ${regen.error ?? "unknown error"}`
  const paths = [
    "docs/roadmap.json",
    ...(existsSync(path.join(root, "docs", "roadmap-finished.json")) ? ["docs/roadmap-finished.json"] : []),
    ...(existsSync(path.join(root, "docs", "ROADMAP.md")) ? ["docs/ROADMAP.md"] : []),
    ...(existsSync(path.join(root, "docs", "CHANGELOG.md")) ? ["docs/CHANGELOG.md"] : []),
    ...(existsSync(path.join(root, "docs", "BACKLOG.md")) ? ["docs/BACKLOG.md"] : []),
    ...(existsSync(path.join(root, "docs", "backlog")) ? ["docs/backlog"] : []),
  ]
  const add = Bun.spawnSync(["git", "add", "--", ...paths], { killSignal: "SIGKILL", timeout: 60_000, cwd: root, stdout: "pipe", stderr: "pipe" })
  if (add.exitCode !== 0) {
    return { ok: false, committed: false, error: new TextDecoder().decode(add.stderr).trim() || "git add failed" }
  }
  const staged = Bun.spawnSync(["git", "diff", "--cached", "--quiet"], { killSignal: "SIGKILL", timeout: 60_000, cwd: root, stdout: "pipe", stderr: "pipe" })
  if (staged.exitCode === 0) return { ok: true, committed: false, ...(warning ? { warning } : {}) }
  const commit = Bun.spawnSync(["git", "commit", "--no-verify", "-m", message], { killSignal: "SIGKILL", timeout: 60_000,
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (commit.exitCode !== 0) {
    return {
      ok: false,
      committed: false,
      error: new TextDecoder().decode(commit.stderr).trim() || "git commit failed",
    }
  }
  return { ok: true, committed: true, ...(warning ? { warning } : {}) }
}

export interface MergeProofCheck {
  /** merge sha is not an ancestor of the audited HEAD */
  unproven: string[]
  /** the commit is in the trunk, but no merge-audit artifact certifies it */
  missingArtifact: string[]
  /** items merged with execution isolation disabled by a human waiver */
  waivers: string[]
}

/**
 * The merge SHA recorded by `finish`/`reconcile` is the only durable proof that
 * the item's commit is in this trunk (the task branch is deleted after the
 * merge). A merged row whose proof is not an ancestor of HEAD is a false merge:
 * a passing verifier must not promote it to done. Shared by the full completion
 * sweep and the scoped completion audit, so both gates stay identical.
 */
export function checkMergeProofs(root: string, features: any[]): MergeProofCheck {
  const unproven: string[] = []
  const missingArtifact: string[] = []
  const waivers: string[] = []
  for (const feature of features) {
    const id = feature?.id
    const sha = feature?.review?.merged_sha
    if (typeof id !== "string" || typeof sha !== "string" || sha.length === 0) continue
    if (!commitInTrunk(root, sha)) {
      unproven.push(id)
      continue
    }
    // The commit is in HEAD, but the writer's contract is an artifact: a row
    // without one was not produced by a real finish. Completion audit must not promote
    // it, even if a hand edit managed to write a plausible merged_sha.
    const proof = verifyMergeArtifact(root, id, { mode: "history", mergedSha: sha })
    if (!proof.ok) {
      missingArtifact.push(id)
      continue
    }
    // A human waiver disables execution isolation. It is legal, but completion-audit
    // must report it: an invisible waiver is why the sandbox silently rotted.
    if (proof.artifact.version !== 1 && proof.artifact.sandbox?.mode === "off") {
      const waiver = proof.artifact.sandbox.waiver
      waivers.push(`${id}${waiver ? ` (owner: ${waiver.owner}, expires: ${waiver.expires})` : ""}`)
    }
  }
  return { unproven, missingArtifact, waivers }
}

export interface AuditInput {
  root: string
  command?: string
  /**
   * The session that owns this audit, when one exists. Escalations filed for a
   * human-blocked item are attributed to it; without a session they are filed
   * project-scoped (the tool accepts both).
   */
  sessionID?: string
  /**
   * Pre-flight ("active") vs completion ("all"). See `resolveAuditCommand`.
   * Defaults to "all": a manual/forced audit is a full regression sweep.
   */
  scope?: "active" | "all"
  /**
   * Audit mode. `full` is the explicit whole-roadmap sweep (`--all`, only from
   * a requested release audit); `scoped` is the early dependency-boundary check
   * of merged-since-last plus one-hop dependents; `completion` verifies every
   * merged row plus its one-hop dependents and promotes the passing ones to
   * `done` without ever running the whole archive. Defaults from `scope`:
   * "all" -> full, "active" -> scoped.
   */
  mode?: AuditMode
  timeoutMs?: number
  /** Tool-call abort signal: a deadline or Esc must kill the verifier tree. */
  signal?: AbortSignal
  /** Streams a visible line for the tool/chat row while the audit runs. */
  onProgress?: (line: string) => void
  /**
   * Write the durable completion report after a completion ("all") audit. It
   * runs alongside the roadmap verifier, never replaces it, and is 0 LLM: it
   * aggregates the recorded review verdicts and the deterministic scan. A code
   * audit is a `project-audit`, not this. Defaults to true.
   */
  fullReport?: boolean
  /**
   * The metrics run this audit belongs to. When set, escaped defects found in
   * items the run accepted are recorded there and the review quality is
   * printed with the verdict.
   */
  run?: string
  /**
   * Injectable report runner (tests); defaults to the scan-only completion
   * artifact. `audit: false` and `completion: true` are always passed, so a
   * completion audit cannot start an LLM pass even if the default changes.
   */
  fullReportRunner?: (input: {
    root: string
    signal?: AbortSignal
    onProgress?: (line: string) => void
    audit?: boolean
    completion?: boolean
    review?: FullAudit.AuditReportReview
  }) => Promise<FullAudit.FullAuditReportResult>
  /**
   * Run the in-process full code audit (`scripts/audit-ci.ts --full`) before the
   * roadmap verifier. Defaults to true: a failing codebase must not promote.
   * The audit orchestrator runs the full scan itself and passes `false`, so the
   * completion audit pays for one scan instead of two.
   */
  codeAudit?: boolean
}

/** Run the whole-roadmap verifier in the trunk. Never throws. */
export async function run(input: AuditInput): Promise<AuditRun> {
  // A previous process may have left a verifier group running. Reap it before
  // this audit starts, so ghosts do not accumulate across restarts.
  await reapStaleVerifiers()
  // Only one audit may run per project root: they share `build/`, the database
  // and Playwright, so two concurrent runs produce false FAILs that self-heal
  // turns into re-opened DONE work (2026-11-05). Acquire BEFORE any status
  // mutation, so only the owner normalizes and settles.
  const lock = acquireAuditLock(input.root)
  if (!lock.acquired) {
    const snapshot = summarize(input.root)
    const summary = snapshot.ok ? snapshot.summary : undefined
    return {
      ...emptyRun(),
      busy: true,
      error: lock.pid
        ? `another roadmap audit is already running for this project (pid ${lock.pid})`
        : "another roadmap audit is already running for this project",
      done: summary?.done ?? 0,
      total: summary?.total ?? 0,
      inProgress: summary?.inProgress ?? [],
    }
  }
  try {
    // The trunk writer lock serializes completion-audit with finish/merge across runner
    // processes: an item merged mid-audit would otherwise never be covered by
    // this verdict. Reentrant when the merge-queue drain already holds it.
    // An audit may have to wait for a foreign finish/verify section: the long
    // wait is explicit here, not the default every caller inherits.
    return await withTrunkLock(input.root, () => runLocked(input), {
      timeoutMs: FOREIGN_SECTION_WAIT_MS,
    })
  } finally {
    rmSync(lock.path, { force: true })
  }
}

async function runLocked(input: AuditInput): Promise<AuditRun> {
  let mode: AuditMode = requestedMode(input)
  const empty: AuditRun = emptyRun(mode)
  // A direct edit to `done` must not skip the review state: normalize it first,
  // so this audit verifies it and is the only thing that can keep it done.
  const warnings: string[] = []
  const normalized = normalizeUnreviewedDone(input.root)
  if (!normalized.ok) warnings.push(`could not normalize unreviewed done items: ${normalized.error ?? "unknown error"}`)
  warnings.push(...normalized.warnings)

  const roadmap = readRoadmapFile(input.root)
  if (roadmap.error) return { ...empty, warnings, error: `no readable docs/roadmap.json in ${input.root}: ${roadmap.error}` }
  const summary = Autopilot.roadmapSummaryFrom(roadmap.json)
  if (!summary.hasFeatures) {
    return { ...empty, warnings, error: `docs/roadmap.json in ${input.root} has no features to audit` }
  }

  // Defense in depth: the entry gates already resolved the mode, but the plan
  // could have gained work since. Promotion never runs mid-plan.
  const guard = guardPromotionMode({ mode, actionable: summary.actionable })
  if (guard.note) warnings.push(guard.note)
  if (guard.degraded) empty.mode = guard.mode
  mode = guard.mode

  const rows: any[] = Array.isArray((roadmap.json as any)?.features) ? (roadmap.json as any).features : []
  const scope = computeAuditScope(rows as ScopeFeature[], { mode })

  // A scoped audit runs the scope's own directives only: it never shells out to
  // the whole-project verifier, which is the expensive half of a full sweep.
  const command = mode === "full" ? resolveAuditCommand(input.root, input.command, "all") : undefined
  if (mode === "full" && !command) {
    return {
      ...empty,
      warnings,
      error: "no roadmap verifier found; pass command=... (for example `bun run scripts/verify-roadmap.ts`)",
      done: summary.done,
      total: summary.total,
      inProgress: summary.inProgress,
    }
  }

  const timeoutMs = input.timeoutMs ?? auditTimeoutMs()
  if (mode !== "full") {
    const shared = { input, rows, scope, timeoutMs, warnings, summary }
    // A completion audit promotes, so it runs one feature at a time and writes
    // each promotion before the next one: an interruption must leave durable
    // progress instead of discarding the whole batch (the PM4 2 h 03 min spin).
    if (mode === "completion") return runCompletionWave(shared)
    return runScoped(shared)
  }
  // Unreachable after the guard above; kept so `command` stays narrowed.
  if (!command) return { ...empty, warnings, error: "no roadmap verifier found; pass command=..." }
  // The code audit runs first: it is the cheap half of completion-audit and a failing
  // codebase must not be promoted no matter what the roadmap verifier says.
  let codeAudit: { command: string; ok: boolean; exitCode: number; output: string; timedOut?: boolean } | undefined
  const fullCommand = input.codeAudit === false ? undefined : resolveFullAuditCommand(input.root)
  if (fullCommand) {
    input.onProgress?.(`▶ ${fullCommand}\n`)
    const code = await runVerifier({
      root: input.root,
      command: fullCommand,
      timeoutMs,
      signal: input.signal,
      onOutput: input.onProgress,
    })
    recordPhase({ phase: "audit", tokens: emptyTokens(), calls: 1, wallMs: code.durationMs })
    codeAudit = {
      command: fullCommand,
      ok: code.ok,
      exitCode: code.code,
      output: code.output,
      ...(code.timedOut ? { timedOut: true } : {}),
    }
  }

  input.onProgress?.(`▶ ${command}\n`)
  let result = await runVerifier({
    root: input.root,
    command,
    timeoutMs,
    signal: input.signal,
    onOutput: input.onProgress,
  })
  recordPhase({ phase: "audit", tokens: emptyTokens(), calls: 1, wallMs: result.durationMs })

  // Attribution and the promotion gate.
  //
  // The project verifier may only inspect `done` features (PM4's
  // scripts/verify-roadmap.ts does exactly that), so a PASS from it does not
  // prove merged work is complete: run those directives here, in the merged
  // trunk, before any promotion.
  //
  // The same directives are the only honest source of blame when a verifier
  // fails WITHOUT naming a feature. A `FAIL <id>` line comes from the project
  // verifier's output contract, and a verifier killed mid-run (SIGKILL/OOM,
  // exit 128+signal) never reaches the failing feature at all. An audit that
  // cannot name a merged item must not send it back to in_progress — the
  // 2026-11-05 incident returned four good ds-* items because the verifier was
  // killed at 18.7s and its output contained no FAIL line.
  const reviewed = (roadmap.json as any)?.features?.filter?.((feature: any) => normalizeStatus(feature?.status) === MERGED_STATUS) ?? []
  const expected = reviewed.map((feature: any) => feature.id).filter((id: unknown): id is string => typeof id === "string")
  const reviewedIds = new Set(expected)
  // Attribution must come from the verifier's own report, captured before any
  // merged directive appends its failure text below. stdout is the report;
  // stderr is appended last and under `bash -lc` starts with shell-init noise
  // from a broken profile, so it is only a fallback when stdout is empty.
  const failedIds = result.ok ? [] : scanFailedIds(result.stdout, result.output)
  const failedInReview = failedIds.filter((id) => reviewedIds.has(id))
  const failedDone = failedIds.filter((id) => !reviewedIds.has(id))
  // 128+n is a signal kill: the verifier itself died, so its output ended
  // wherever the kill landed and it never reached a verdict.
  const verifierInterrupted = !result.ok && (result.timedOut || result.cancelled || (result.code > 128 && result.code <= 192))
  const shouldVerifyReviewed = reviewed.length > 0 && (result.ok || (!verifierInterrupted && failedIds.length === 0))
  let heldForEvidence: string[] = []
  let directiveFailures: InReviewFailure[] = []
  let directivesCancelled = false
  let directivesCancelReason: string | undefined
  let skipped: AuditSkippedDirective[] = []
  let directivesRun = 0
  if (shouldVerifyReviewed) {
    // The batch-review ledger is read once, not per feature. A project that
    // never ran the gate has no file and is not blocked by it; once the ledger
    // exists, every merged item must carry its own proven verdict.
    // Promotion evidence is the row's own `review.batch` — durable, committed
    // with the roadmap — not the gitignored ledger a trunk clean can wipe. A
    // merge without a gate records an explicit `waived` entry instead of leaving
    // a hole, and legacy rows get one through `roadmap waive-batch` after the
    // merge is proven in the trunk.
    const batchReviewEvidence = batchEvidenceGate(reviewed as RoadmapFeature[])
    heldForEvidence = batchReviewEvidence.unproven
    if (!batchReviewEvidence.ok) {
      warnings.push(
        `merged item(s) have no recorded batch-review verdict: ${batchReviewEvidence.unproven.join(", ")}; ` +
          `they cannot be promoted to done. ${batchReviewEvidence.reason}`,
      )
    }
    const verified = await verifyFeatureDirectives({
      root: input.root,
      features: reviewed,
      timeoutMs,
      signal: input.signal,
      onProgress: input.onProgress,
    })
    directiveFailures = verified.failures
    directivesCancelled = verified.cancelled
    directivesCancelReason = verified.cancelReason
    skipped = verified.skipped
    directivesRun = verified.directives
    // A cancelled audit must never promote (it did not finish) and must never
    // blame an item (the cancellation is not a code failure).
    if (result.ok && (verified.failures.length > 0 || verified.cancelled)) {
      result = {
        ...result,
        ok: false,
        code: 1,
        timedOut: verified.timedOut,
        output: verified.failures.length > 0
          ? [result.output, "", ...verified.failures.map((item) => item.text)].join("\n")
          : result.output,
      }
    }
  }
  // Fold the full code audit into the verdict. Exit 1 means a new confirmed
  // finding, exit 2 an incomplete audit; neither may promote a merged item.
  if (codeAudit && !codeAudit.ok) {
    result = {
      ...result,
      ok: false,
      code: codeAudit.exitCode,
      timedOut: result.timedOut || codeAudit.timedOut === true,
      output: [
        result.output,
        "",
        "--- audit project-audit (code) ---",
        `command: ${codeAudit.command}`,
        `exit: ${codeAudit.exitCode} (0 clean, 1 new confirmed finding, 2 incomplete)`,
        tail(codeAudit.output, 40),
      ].join("\n"),
    }
  }
  const interrupted = verifierInterrupted || directivesCancelled
  const interruptedReason =
    (verifierInterrupted ? result.cancelReason : undefined) ||
    (directivesCancelled ? directivesCancelReason : undefined) ||
    (interrupted ? `exit ${result.code}` : undefined)
  if (interrupted) {
    const label = result.cancelled || directivesCancelled ? "cancelled" : result.timedOut ? "timeout" : `exit ${result.code}`
    warnings.push(
      `the roadmap audit was interrupted before it finished (${label}${interruptedReason ? `: ${interruptedReason}` : ""}); ` +
        `its verdict is incomplete, so no merged item was returned — ${expected.length} item(s) stay merged`,
    )
  } else if (codeAudit && !codeAudit.ok) {
    warnings.push(
      `the full code audit failed (exit ${codeAudit.exitCode}); no merged item was promoted — fix the audit findings, then audit again`,
    )
  } else if (!result.ok && failedIds.length === 0 && directiveFailures.length === 0 && expected.length > 0) {
    warnings.push(
      "the roadmap verifier failed without naming a feature and no merged verify directive failed; " +
        `${expected.length} item(s) stay in review`,
    )
  }

  const auditHead = head(input.root)
  const { unproven: unprovenMerged, missingArtifact: missingMergeProof, waivers: sandboxWaivers } = checkMergeProofs(
    input.root,
    reviewed as any[],
  )
  if (unprovenMerged.length > 0) {
    warnings.push(
      `merged item(s) have no commit in the audited trunk: ${unprovenMerged.join(", ")}; they cannot be promoted to done`,
    )
  }
  if (missingMergeProof.length > 0) {
    warnings.push(
      `merged item(s) have no merge-audit artifact for their recorded commit: ${missingMergeProof.join(", ")}; they cannot be promoted to done`,
    )
  }
  if (sandboxWaivers.length > 0) {
    warnings.push(
      `sandbox waiver(s) in effect: ${sandboxWaivers.join(", ")}; these items merged with execution isolation disabled by a human waiver`,
    )
  }
  // The reason must NAME the failing feature: the tail of the output is the
  // trailing ✅ passes, which told nobody which directive broke. A `FAIL <id>`
  // line from the verifier contract is the most precise blame; a synthesized
  // directive failure is next. stderr is never the reason — `bash -lc` prints
  // shell-init noise there.
  const reasonStdout = result.stdout.trim().length > 0 ? result.stdout : result.output
  const codeAuditFailure =
    codeAudit && !codeAudit.ok
      ? [
          `the full code audit failed: ${codeAudit.command} (exit ${codeAudit.exitCode})`,
          tail(codeAudit.output, 40),
        ].join("\n")
      : undefined
  const reason =
    failedIds.length > 0
      ? [`FAIL ${failedIds.join(", ")}\n${tail(reasonStdout, 20)}`, ...(codeAuditFailure ? ["", codeAuditFailure] : [])].join("\n")
      : directiveFailures.length > 0
        ? [...directiveFailures.map((item) => item.text), ...(codeAuditFailure ? ["", codeAuditFailure] : [])].join("\n")
        : [tail(reasonStdout, 40), ...(codeAuditFailure ? ["", codeAuditFailure] : [])].join("\n")
  const verdict: ReviewAudit = {
    ok: result.ok,
    at: new Date().toISOString(),
    ...(auditHead ? { head: auditHead } : {}),
    ...(command ? { command } : {}),
    mode: "full",
    scope: {
      features: scope.features,
      mergedSinceLast: scope.mergedSinceLast,
      dependents: scope.dependents,
      reason: scope.reason,
    },
    ...(result.ok ? {} : { error: reason }),
  }
  // Every audit failure gets a repair plan, not a note. The verifier names the
  // failed directive; the classifier routes a design/spec failure to the
  // architect/planner and a code/test failure to the worker, always ending at
  // the reviewer. The auto conductor dispatches that sequence from the
  // continuation, so a re-opened feature cannot be "reported and forgotten".
  const failuresByFeature = parseFailureBlocks(reasonStdout)
  const featureById = new Map<string, any>(
    ((roadmap.json as any)?.features ?? []).filter((feature: any) => typeof feature?.id === "string").map((feature: any) => [feature.id, feature]),
  )
  const dependents = new Map<string, number>()
  for (const feature of (roadmap.json as any)?.features ?? []) {
    const deps = Array.isArray(feature?.depends_on) ? feature.depends_on : Array.isArray(feature?.dependsOn) ? feature.dependsOn : []
    for (const dep of deps) {
      if (typeof dep === "string") dependents.set(dep, (dependents.get(dep) ?? 0) + 1)
    }
  }
  const remediationPlans = new Map<string, ReturnType<typeof planRemediation>>()
  for (const id of [...failedDone, ...failedInReview]) {
    const failed = failuresByFeature.get(id) ?? []
    remediationPlans.set(id, planRemediation({ feature: featureById.get(id), failed, reason, dependents: dependents.get(id) ?? 0 }))
  }
  for (const id of unprovenMerged) {
    const failed: FailedDirective[] = [
      { type: "cmd", target: "git merge-base --is-ancestor <merged_sha> HEAD" },
    ]
    remediationPlans.set(
      id,
      planRemediation({ feature: featureById.get(id), failed, reason: `merged_sha is not in the audited HEAD`, dependents: dependents.get(id) ?? 0 }),
    )
  }
  for (const id of missingMergeProof) {
    const failed: FailedDirective[] = [
      { type: "file", target: `docs/attestations/merge-audits/${id}.json` },
    ]
    remediationPlans.set(
      id,
      planRemediation({
        feature: featureById.get(id),
        failed,
        reason: `no merge-audit artifact proves the recorded merge`,
        dependents: dependents.get(id) ?? 0,
      }),
    )
  }
  const reopen =
    failedDone.length > 0
      ? reopenFeatures(input.root, failedDone, reason, undefined, remediationPlans)
      : { ok: true, reopened: [] as string[], warnings: [] as string[] }
  warnings.push(...reopen.warnings)
  if (!reopen.ok) warnings.push(`could not re-open failing feature(s): ${reopen.error ?? "unknown error"}`)
  const returnOnly = (() => {
    if (result.ok) return undefined
    if (interrupted) return [] as string[]
    if (directiveFailures.length > 0) return directiveFailures.map((item) => item.id)
    if (failedIds.length > 0) return failedInReview
    return [] as string[]
  })()
  const unproven = [...unprovenMerged, ...missingMergeProof]
  const settled = settleReviews(input.root, verdict, {
    returnOnly,
    ...(unproven.length > 0 ? { reject: unproven } : {}),
    ...(heldForEvidence.length > 0 ? { hold: heldForEvidence } : {}),
  })
  if (!settled.ok) warnings.push(`could not settle reviews: ${settled.error ?? "unknown error"}`)
  warnings.push(...settled.warnings)
  await syncLinkedTasks({
    root: input.root,
    closed: settled.promoted,
    reopened: reopen.reopened,
    warnings,
  })
  // A merged row with no directive was never audited: the sweep had nothing to
  // run for it. Report it next to the directives that could not be executed, so
  // "322 features verified" can never hide rows that were only counted.
  for (const id of settled.skipped) {
    skipped.push({ id, directive: "verify[]", reason: "merged without a verify directive — nothing to audit, not promoted" })
  }
  if (settled.skipped.length > 0) {
    warnings.push(`${settled.skipped.length} merged feature(s) not audited (no verify directive): ${settled.skipped.join(", ")}`)
  }
  // Merged items the audit failed (their own directive failed, or their merge
  // proof is not in the trunk) get the same repair plan.
  const needsRemediation = [...settled.returned, ...unproven].filter((id) => remediationPlans.has(id))
  if (needsRemediation.length > 0) {
    const attached = attachRemediation(input.root, needsRemediation, remediationPlans)
    if (!attached.ok) warnings.push(`could not attach the repair plan: ${attached.error ?? "unknown error"}`)
    else if (attached.updated.length > 0) warnings.push(`repair plan attached to: ${attached.updated.join(", ")}`)
    warnings.push(...attached.warnings)
    await escalateRemediationPending(input.root, input.sessionID)
  }

  // Reviewer quality: completion-audit is the escaped-defect source. A merged item the
  // audit returns was accepted by review and failed later — that is exactly the
  // defect a stamped APPROVED lets through. Record it against the run, then
  // measure precision; below threshold the guard opens a durable ticket
  // instead of passing silently.
  let reviewQuality: ReviewQualitySummary | undefined
  let qualityTicket: QualityTicketResult | undefined
  if (input.run) {
    const runId = input.run
    try {
      const before = summarizeReviewQuality({ run: runId, events: loadReviewQuality(input.root, runId).events })
      const accepted = new Set(before.acceptedItems)
      // Only a CODE failure is a review escape. An item returned because its
      // merge proof is missing was let down by the harness, not approved over
      // a defect; counting it against reviewer precision would be dishonest.
      const codeFailures = new Set<string>([
        ...failedInReview,
        ...directiveFailures.map((failure) => failure.id),
      ])
      const finding = tail(result.output.trim() ? result.output : reason, 6)
      for (const id of new Set(settled.returned)) {
        if (!accepted.has(id) || !codeFailures.has(id)) continue
        const escaped = recordEscapedDefect({ root: input.root, run: runId, item: id, source: "audit", finding })
        if (!escaped.ok) warnings.push(`review quality: could not record the escaped defect for "${id}": ${escaped.error}`)
      }
      const log = loadReviewQuality(input.root, runId)
      reviewQuality = summarizeReviewQuality({ run: runId, events: log.events, invalid: log.invalid })
      qualityTicket = openReviewQualityTicket({ root: input.root, summary: reviewQuality })
      if (qualityTicket.error) warnings.push(`review quality: ${qualityTicket.error}`)
      else if (qualityTicket.opened) {
        warnings.push(`reviewer precision is below threshold; opened ${qualityTicket.path}`)
      }
    } catch (error) {
      warnings.push(`review quality could not be evaluated: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // A PASS must move every item it claims to have verified. Silence here is
  // how the 2026-11-04 audit returned PASS with `promoted: []` and nothing moved.
  let ok = result.ok && settled.ok
  if (result.ok && settled.ok) {
    // Rows with no directive are reported as skipped, not as missing: there was
    // nothing to verify, so a PASS cannot be blamed for not promoting them.
    const missing = expected.filter(
      (id: string) => !settled.promoted.includes(id) && !settled.skipped.includes(id),
    )
    if (missing.length > 0) {
      ok = false
      warnings.push(
        `audit promotion invariant violated: the verifier passed but these merged item(s) were not promoted: ${missing.join(", ")}. ` +
          "This is a harness failure, not a code failure; the audit is reported as FAIL so the state cannot silently diverge.",
      )
    }
  } else if (result.ok && !settled.ok) {
    warnings.push("the verifier passed but the review state could not be written; reporting FAIL to avoid a false promotion")
  }

  if (settled.promoted.length > 0 || settled.returned.length > 0 || reopen.reopened.length > 0) {
    const message = result.ok
      ? `docs(roadmap): audit passed — promote ${settled.promoted.length} reviewed feature(s) to done`
      : `docs(roadmap): audit failed — ${settled.returned.length} failed (kept merged; only a false merge is requeued)` +
        (reopen.reopened.length > 0 ? `, re-open ${reopen.reopened.length} done feature(s) for a fix` : "")
    const committed = commitReviewMetadata(input.root, message)
    if (!committed.ok) warnings.push(`could not commit the audit result: ${committed.error ?? "unknown error"}`)
    else if (committed.warning) warnings.push(committed.warning)
  }

  // The completion report is the durable artifact of a finished roadmap run.
  // It is 0 LLM: the roadmap verifier plus the deterministic scan plus the
  // review verdicts already recorded for the run. The code audit (agents) is
  // the separate `project-audit` entry point; running it here would spend
  // tokens on every completion and still not be the batch semantics.
  // A cancelled or errored audit writes nothing.
  let fullReport: AuditRun["fullReport"]
  if ((input.scope ?? "all") === "all" && input.fullReport !== false && !interrupted) {
    const runner = input.fullReportRunner ?? FullAudit.runFullAuditReport
    try {
      const report = await runner({
        root: input.root,
        audit: false,
        completion: true,
        ...(reviewQuality ? { review: reviewQuality } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
        ...(input.onProgress ? { onProgress: input.onProgress } : {}),
      })
      fullReport = report.ok
        ? { ok: true, ...(report.path ? { path: report.path } : {}) }
        : { ok: false, ...(report.error ? { error: report.error } : {}) }
    } catch (error) {
      fullReport = { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (fullReport && !fullReport.ok) {
      warnings.push(`the completion audit report was not written: ${fullReport.error ?? "unknown error"}`)
    }
  }

  // Recompute after promotion/archiving: the reported done count must be the
  // state the audit actually accepted, not the pre-transition snapshot.
  const after = readRoadmapFile(input.root)
  const finalSummary = after.error ? summary : Autopilot.roadmapSummaryFrom(after.json)
  const metrics = recordAuditMetrics(input.root, {
    mode: "full",
    scopeSize: scope.features.length,
    directives: countDirectives(rows as ScopeFeature[], scope.features),
    durationMs: result.durationMs,
  })
  return {
    ok,
    command,
    head: auditHead,
    mode: "full",
    scope,
    metrics,
    skipped,
    done: finalSummary.done,
    total: finalSummary.total,
    inProgress: finalSummary.inProgress,
    exitCode: result.code,
    timedOut: result.timedOut,
    ...(interrupted ? { interrupted: true, ...(interruptedReason ? { interruptedReason } : {}) } : {}),
    output: result.output,
    durationMs: result.durationMs,
    ...(codeAudit ? { codeAudit: { command: codeAudit.command, ok: codeAudit.ok, exitCode: codeAudit.exitCode } } : {}),
    ...(fullReport ? { fullReport } : {}),
    ...(reviewQuality ? { reviewQuality } : {}),
    ...(qualityTicket ? { qualityTicket } : {}),
    promoted: settled.promoted,
    returned: settled.returned,
    ...(settled.held.length > 0 ? { held: settled.held } : {}),
    reopened: reopen.reopened,
    warnings,
  }
}

/** How many features one completion wave may process (0/undefined = unlimited). */
function auditWaveFeatureLimit(): number | undefined {
  const raw = Number(process.env["NOCOWBOY_ROADMAP_AUDIT_WAVE_FEATURES"])
  return Number.isInteger(raw) && raw > 0 ? raw : undefined
}

/** How often a wave archives and commits its durable progress. */
function auditCheckpointFeatures(): number {
  const raw = Number(process.env["NOCOWBOY_ROADMAP_AUDIT_CHECKPOINT_FEATURES"])
  return Number.isInteger(raw) && raw > 0 ? raw : 8
}

/**
 * Dependency-first order within the scope. A wave settles one feature at a
 * time, so a dependent must never be verified before the prerequisite whose
 * merge changed the surface under it. A cycle is not an error here: the audit
 * scope is already the safety boundary, so a cyclic edge is simply not
 * re-ordered (the roadmap validator reports cycles).
 */
function orderByDependencies(ids: readonly string[], byId: ReadonlyMap<string, any>): string[] {
  const wanted = new Set(ids)
  const out: string[] = []
  const seen = new Set<string>()
  const visit = (id: string, stack: Set<string>) => {
    if (seen.has(id) || stack.has(id)) return
    stack.add(id)
    for (const dep of depsOf(byId.get(id))) {
      if (wanted.has(dep)) visit(dep, stack)
    }
    stack.delete(id)
    if (seen.has(id)) return
    seen.add(id)
    out.push(id)
  }
  for (const id of ids) visit(id, new Set())
  return out
}

/** The per-feature verdict a wave records for one settled row. */
function waveVerdict(input: {
  ok: boolean
  at: string
  head: string
  id: string
  reason?: string
}): ReviewAudit {
  return {
    ok: input.ok,
    at: input.at,
    ...(input.head ? { head: input.head } : {}),
    command: "completion verify (1 feature)",
    mode: "completion",
    scope: {
      features: [input.id],
      mergedSinceLast: [input.id],
      dependents: [],
      reason: `completion audit wave: feature ${input.id}`,
    },
    ...(input.ok || !input.reason ? {} : { error: input.reason }),
  }
}

/**
 * Keep the NUTAUSIK board in step with the roadmap.
 *
 * Promotion means the work no longer exists; leaving its task `active` turns the
 * sidebar into a wall of stale "in progress" rows. Re-opening a finished feature
 * (an audit regression) is the same boundary in reverse. Best-effort: a memory
 * outage is a warning, never a failed promotion.
 */
async function syncLinkedTasks(input: {
  root: string
  closed?: readonly string[]
  reopened?: readonly string[]
  warnings: string[]
}): Promise<void> {
  for (const id of input.closed ?? []) {
    const result = await closeLinkedTask({
      root: input.root,
      featureId: id,
      reason: "feature promoted to done by completion-audit",
    })
    input.warnings.push(...result.warnings)
  }
  for (const id of input.reopened ?? []) {
    const result = await reopenLinkedTask({
      root: input.root,
      featureId: id,
      reason: "completion-audit found a regression in a finished feature",
    })
    input.warnings.push(...result.warnings)
  }
}

/**
 * Completion audit as a wave: verify one feature, settle it (promote/return) to
 * disk immediately, then move on.
 *
 * Why not one batch: the old path verified the whole scope, then settled once.
 * A verifier killed after 4 of 5 features discarded all four results, so a
 * 43-feature completion audit that never reached its last directive promoted
 * nothing, run after run. The wave makes progress durable: a promotion settles
 * and (at a checkpoint) archives before the next feature starts.
 *
 * The wave stops only BETWEEN features — on an interruption (cancel/timeout/
 * signal), when the remaining time budget is below 20 %, or when
 * NOCOWBOY_ROADMAP_AUDIT_WAVE_FEATURES is reached. It never blames an
 * unprocessed feature and never writes `ok: false` to one: an interruption is
 * not evidence against code nobody disproved.
 */
async function runCompletionWave(args: {
  input: AuditInput
  rows: any[]
  scope: AuditScope
  timeoutMs: number
  warnings: string[]
  summary: Autopilot.RoadmapSummary
}): Promise<AuditRun> {
  const { input, scope } = args
  const mode: AuditMode = "completion"
  const warnings = [...args.warnings]
  const started = Date.now()
  const byId = new Map<string, any>()
  for (const row of args.rows) {
    const id = scopeId(row)
    if (id) byId.set(id, row)
  }
  const ordered = orderByDependencies(scope.features, byId)
  const mergedInScope = ordered.filter((id) => statusOf(byId.get(id)) === "merged")
  const doneInScope = new Set(ordered.filter((id) => statusOf(byId.get(id)) === "done"))
  const auditHead = head(input.root)

  // The gates that apply to the whole scope are read once, not per feature: a
  // merge proof or a batch-review ledger cannot change mid-wave.
  const proof = checkMergeProofs(
    input.root,
    mergedInScope.map((id) => byId.get(id)).filter((feature): feature is any => feature !== undefined),
  )
  if (proof.unproven.length > 0) {
    warnings.push(
      `merged item(s) have no commit in the audited trunk: ${proof.unproven.join(", ")}; they cannot be promoted to done`,
    )
  }
  if (proof.missingArtifact.length > 0) {
    warnings.push(
      `merged item(s) have no merge-audit artifact for their recorded commit: ${proof.missingArtifact.join(", ")}; they cannot be promoted to done`,
    )
  }
  if (proof.waivers.length > 0) {
    warnings.push(
      `sandbox waiver(s) in effect: ${proof.waivers.join(", ")}; these items merged with execution isolation disabled by a human waiver`,
    )
  }
  const rejected = new Set([...proof.unproven, ...proof.missingArtifact])
  const batchReviewEvidence = batchEvidenceGate(
    mergedInScope.map((id) => byId.get(id)).filter((row): row is RoadmapFeature => row !== undefined),
  )
  if (!batchReviewEvidence.ok) {
    warnings.push(
      `merged item(s) have no recorded batch-review verdict: ${batchReviewEvidence.unproven.join(", ")}; ` +
        `they cannot be promoted to done. ${batchReviewEvidence.reason}`,
    )
  }

  const dependents = new Map<string, number>()
  for (const row of args.rows) {
    for (const dep of depsOf(row)) dependents.set(dep, (dependents.get(dep) ?? 0) + 1)
  }
  const plans = new Map<string, ReturnType<typeof planRemediation>>()
  const addPlan = (failure: InReviewFailure) => {
    if (plans.has(failure.id)) return
    plans.set(
      failure.id,
      planRemediation({
        feature: byId.get(failure.id),
        failed: failure.directive ? [{ type: "cmd", target: failure.directive }] : [],
        reason: failure.text,
        dependents: dependents.get(failure.id) ?? 0,
      }),
    )
  }
  for (const id of rejected) {
    if (plans.has(id)) continue
    plans.set(
      id,
      planRemediation({
        feature: byId.get(id),
        failed: [{ type: "cmd", target: "git merge-base --is-ancestor <merged_sha> HEAD" }],
        reason: proof.unproven.includes(id)
          ? "merged_sha is not in the audited HEAD"
          : "no merge-audit artifact proves the recorded merge",
        dependents: dependents.get(id) ?? 0,
      }),
    )
  }

  const cache = new Map<string, Awaited<ReturnType<typeof runVerifier>>>()
  const waveLimit = auditWaveFeatureLimit()
  const checkpointEvery = auditCheckpointFeatures()
  const deadline = started + args.timeoutMs
  const promoted: string[] = []
  const returned: string[] = []
  const held: string[] = []
  const reopened: string[] = []
  const failures: InReviewFailure[] = []
  const skipped: AuditSkippedDirective[] = []
  let directivesRun = 0
  let processed = 0
  // Measured cost of the features already verified in this wave. A fixed batch
  // size had to be guessed by hand (and was guessed wrong); the average is the
  // only honest estimate of whether the NEXT feature still fits.
  let measuredMs = 0
  let interrupted = false
  let interruptedReason: string | undefined
  let stoppedForBudget = false
  let settleOk = true

  const flush = (message: string) => {
    const archived = archiveTerminalFeatures(input.root)
    if (!archived.ok) warnings.push(`roadmap archive failed: ${archived.error ?? "unknown error"}`)
    warnings.push(...archived.warnings)
    const committed = commitReviewMetadata(input.root, message)
    if (!committed.ok) {
      warnings.push(`could not commit the audit result: ${committed.error ?? "unknown error"}`)
    } else if (committed.warning) warnings.push(committed.warning)
  }

  for (const id of ordered) {
    if (input.signal?.aborted) {
      interrupted = true
      interruptedReason = abortReason(input.signal)
      break
    }
    if (waveLimit !== undefined && processed >= waveLimit) break
    // Re-checked before each feature, so a wave is cut only BETWEEN features:
    // never after a directive started, never across a half-written settle.
    //
    // Starting a feature that cannot finish is the worst outcome: it burns its
    // whole cost and yields no verdict. The 20 % margin alone only says "there
    // is still time", not "there is enough time for the next feature", so the
    // measured average is subtracted as well. This is the automatic form of the
    // manual `NOCOWBOY_ROADMAP_AUDIT_WAVE_FEATURES=4` workaround.
    const margin = Math.floor(args.timeoutMs * 0.2)
    const remainingMs = deadline - Date.now()
    const projectedMs = processed > 0 ? Math.ceil(measuredMs / processed) : 0
    if (remainingMs < margin || (projectedMs > 0 && remainingMs - margin < projectedMs)) {
      stoppedForBudget = true
      break
    }
    const feature = byId.get(id)
    if (!feature) continue
    const at = new Date().toISOString()
    const isMerged = statusOf(feature) === "merged"

    const featureStarted = Date.now()
    const verified = await verifyFeature({
      root: input.root,
      feature,
      timeoutMs: args.timeoutMs,
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.onProgress ? { onProgress: input.onProgress } : {}),
      cache,
    })
    measuredMs += Date.now() - featureStarted
    directivesRun += verified.directives
    failures.push(...verified.failures)
    skipped.push(...verified.skipped)
    for (const failure of verified.failures) addPlan(failure)
    processed += 1
    if (verified.cancelled) {
      interrupted = true
      interruptedReason = verified.cancelReason ?? "the verifier did not reach a verdict"
      break
    }
    const featureOk = verified.failures.length === 0
    const reason = verified.failures.map((failure) => failure.text).join("\n")

    if (isMerged) {
      // A merge proof that is not in the trunk is returned even when its own
      // directives pass: `done` would claim code the audited HEAD does not have.
      const settled = settleReviews(input.root, waveVerdict({ ok: featureOk, at, head: auditHead, id, reason }), {
        only: [id],
        promote: true,
        archive: false,
        returnOnly: featureOk ? [] : [id],
        ...(rejected.has(id) ? { reject: [id] } : {}),
        ...(batchReviewEvidence.unproven.includes(id) ? { hold: [id] } : {}),
      })
      if (!settled.ok) {
        settleOk = false
        warnings.push(`could not settle scoped reviews: ${settled.error ?? "unknown error"}`)
      }
      promoted.push(...settled.promoted)
      returned.push(...settled.returned)
      held.push(...settled.held)
      warnings.push(...settled.warnings)
    } else if (doneInScope.has(id) && !featureOk) {
      // A done row that no longer passes is work, not history: re-open it so the
      // conductor fixes the regression before the next promotion.
      const result = reopenFeatures(input.root, [id], reason, undefined, plans)
      if (!result.ok) {
        settleOk = false
        warnings.push(`could not re-open failing feature(s): ${result.error ?? "unknown error"}`)
      }
      reopened.push(...result.reopened)
      warnings.push(...result.warnings)
    }

    if (processed % checkpointEvery === 0) {
      flush(`docs(roadmap): completion audit wave — ${promoted.length} promoted, ${returned.length} returned`)
    }
  }

  await syncLinkedTasks({ root: input.root, closed: promoted, reopened, warnings })

  const remaining = Math.max(0, ordered.length - processed)
  if (processed > 0 && processed % checkpointEvery !== 0) {
    flush(`docs(roadmap): completion audit wave — ${promoted.length} promoted, ${returned.length} returned`)
  }
  if (interrupted) {
    warnings.push(
      `the roadmap audit was interrupted before it finished (${interruptedReason ?? "the verifier did not reach a verdict"}); ` +
        `its verdict is incomplete, so unverified item(s) were not returned — ${remaining} item(s) stay merged for the next run`,
    )
  } else if (remaining > 0) {
    warnings.push(
      `the completion audit wave processed ${processed} of ${ordered.length} feature(s); ` +
        `${remaining} item(s) stay merged and are picked up by the next run (${stoppedForBudget ? "time budget" : "wave limit"})`,
    )
  }
  const needsRemediation = [...returned, ...reopened].filter((id) => plans.has(id))
  if (needsRemediation.length > 0) {
    const attached = attachRemediation(input.root, needsRemediation, plans)
    if (!attached.ok) warnings.push(`could not attach the repair plan: ${attached.error ?? "unknown error"}`)
    else if (attached.updated.length > 0) warnings.push(`repair plan attached to: ${attached.updated.join(", ")}`)
    warnings.push(...attached.warnings)
    await escalateRemediationPending(input.root, input.sessionID)
  }

  const after = readRoadmapFile(input.root)
  const finalSummary = after.error ? args.summary : Autopilot.roadmapSummaryFrom(after.json)
  const durationMs = Date.now() - started
  const ok = !interrupted && failures.length === 0 && settleOk
  const metrics = recordAuditMetrics(input.root, {
    mode,
    scopeSize: ordered.length,
    directives: directivesRun,
    durationMs,
  })
  return {
    ok,
    command: `${mode} verify wave (${ordered.length} feature(s))`,
    head: auditHead,
    mode,
    scope,
    metrics,
    skipped,
    done: finalSummary.done,
    total: finalSummary.total,
    inProgress: finalSummary.inProgress,
    exitCode: ok ? 0 : 1,
    timedOut: interrupted && interruptedReason?.startsWith("timeout") === true,
    ...(interrupted ? { interrupted: true, ...(interruptedReason ? { interruptedReason } : {}) } : {}),
    ...(remaining > 0 || interrupted ? { partial: true } : {}),
    wave: { processed, remaining, promoted, returned },
    output: failures.map((failure) => failure.text).join("\n"),
    durationMs,
    promoted,
    returned,
    ...(held.length > 0 ? { held } : {}),
    ...(reopened.length > 0 ? { reopened } : {}),
    warnings,
  }
}

/**
 * Scoped audit: the dependency boundary check.
 *
 * It verifies exactly the computed scope's own directives, records the early
 * signal and never runs the whole-project verifier or promotes anything.
 * `runCompletionWave` is the promoting counterpart.
 */
async function runScoped(args: {
  input: AuditInput
  rows: any[]
  scope: AuditScope
  timeoutMs: number
  warnings: string[]
  summary: Autopilot.RoadmapSummary
}): Promise<AuditRun> {
  const { input, scope } = args
  const mode: AuditMode = "scoped"
  const warnings = [...args.warnings]
  const started = Date.now()
  const byId = new Map<string, any>()
  for (const row of args.rows) {
    const id = scopeId(row)
    if (id) byId.set(id, row)
  }
  const selected = scope.features.map((id) => byId.get(id)).filter((feature): feature is any => feature !== undefined)
  const mergedInScope = scope.features.filter((id) => statusOf(byId.get(id)) === "merged")
  const doneInScope = scope.features.filter((id) => statusOf(byId.get(id)) === "done")
  const verified = await verifyFeatureDirectives({
    root: input.root,
    features: selected,
    timeoutMs: args.timeoutMs,
    signal: input.signal,
    onProgress: input.onProgress,
  })
  const failedIds = new Set(verified.failures.map((failure) => failure.id))
  const interrupted = verified.cancelled
  const interruptedReason = interrupted ? verified.cancelReason : undefined
  const ok = !interrupted && verified.failures.length === 0
  const auditHead = head(input.root)
  if (interrupted) {
    warnings.push(
      `the roadmap audit was interrupted before it finished (${interruptedReason ?? "the verifier did not reach a verdict"}); ` +
        `its verdict is incomplete, so no merged item was returned — ${mergedInScope.length} item(s) stay merged`,
    )
  }
  const reason = verified.failures.map((failure) => failure.text).join("\n")
  const verdict: ReviewAudit = {
    ok,
    at: new Date().toISOString(),
    ...(auditHead ? { head: auditHead } : {}),
    command: `${mode} verify (${scope.features.length} feature(s))`,
    mode,
    scope: {
      features: scope.features,
      mergedSinceLast: scope.mergedSinceLast,
      dependents: scope.dependents,
      reason: scope.reason,
    },
    ...(ok || interrupted ? {} : { error: reason }),
  }

  // Repair plans for the scope members that failed: a scoped FAIL is actionable
  // work, never just a reported number.
  const byIdDependents = new Map<string, number>()
  for (const row of args.rows) {
    const deps = Array.isArray((row as { depends_on?: unknown }).depends_on)
      ? ((row as { depends_on: unknown[] }).depends_on)
      : Array.isArray((row as { dependsOn?: unknown }).dependsOn)
        ? ((row as { dependsOn: unknown[] }).dependsOn)
        : []
    for (const dep of deps) {
      if (typeof dep === "string") byIdDependents.set(dep, (byIdDependents.get(dep) ?? 0) + 1)
    }
  }
  const plans = new Map<string, ReturnType<typeof planRemediation>>()
  for (const failure of verified.failures) {
    if (plans.has(failure.id)) continue
    plans.set(
      failure.id,
      planRemediation({
        feature: byId.get(failure.id),
        failed: failure.directive ? [{ type: "cmd", target: failure.directive }] : [],
        reason: failure.text,
        dependents: byIdDependents.get(failure.id) ?? 0,
      }),
    )
  }

  // Only the failing merged rows are returned; a sibling that passed keeps its
  // early-signal verdict — a scoped audit never promotes.
  const returnOnly = interrupted ? [] : [...failedIds].filter((id) => mergedInScope.includes(id))
  const settled =
    mergedInScope.length > 0
      ? settleReviews(input.root, verdict, {
          only: mergedInScope,
          promote: false,
          returnOnly,
        })
      : {
          ok: true,
          promoted: [] as string[],
          returned: [] as string[],
          held: [] as string[],
          skipped: [] as string[],
          warnings: [] as string[],
        }
  if (!settled.ok) warnings.push(`could not settle scoped reviews: ${settled.error ?? "unknown error"}`)
  warnings.push(...settled.warnings)
  for (const id of settled.skipped) {
    warnings.push(
      `${id}: not promoted — merged without a verify directive (nothing was audited)`,
    )
  }

  const failedDone = interrupted ? [] : [...failedIds].filter((id) => doneInScope.includes(id))
  const reopen =
    failedDone.length > 0
      ? reopenFeatures(input.root, failedDone, reason, undefined, plans)
      : { ok: true, reopened: [] as string[], warnings: [] as string[] }
  warnings.push(...reopen.warnings)
  if (!reopen.ok) warnings.push(`could not re-open failing feature(s): ${reopen.error ?? "unknown error"}`)
  await syncLinkedTasks({ root: input.root, reopened: reopen.reopened, warnings })

  const needsRemediation = [...settled.returned, ...reopen.reopened].filter((id) => plans.has(id))
  if (needsRemediation.length > 0) {
    const attached = attachRemediation(input.root, needsRemediation, plans)
    if (!attached.ok) warnings.push(`could not attach the repair plan: ${attached.error ?? "unknown error"}`)
    else if (attached.updated.length > 0) warnings.push(`repair plan attached to: ${attached.updated.join(", ")}`)
    warnings.push(...attached.warnings)
    await escalateRemediationPending(input.root, input.sessionID)
  }

  if (mergedInScope.length > 0 || settled.returned.length > 0 || reopen.reopened.length > 0 || settled.promoted.length > 0) {
    const message = ok
      ? `docs(roadmap): scoped audit passed — record early signal for ${mergedInScope.length} merged feature(s)`
      : `docs(roadmap): ${mode} audit failed — ${settled.returned.length} failed (kept merged; only a false merge is requeued)` +
        (reopen.reopened.length > 0 ? `, re-open ${reopen.reopened.length} done feature(s)` : "")
    const committed = commitReviewMetadata(input.root, message)
    if (!committed.ok) warnings.push(`could not commit the ${mode} audit result: ${committed.error ?? "unknown error"}`)
    else if (committed.warning) warnings.push(committed.warning)
  }

  if (settled.promoted.length > 0) {
    // Invariant: a boundary audit must never promote. Reaching this is a
    // harness bug, so report FAIL instead of a false promotion.
    warnings.push("scoped audit promotion invariant violated: a scoped PASS must not promote merged work")
  }
  warnings.push(
    "scoped audit is an early boundary signal; merged work is promoted by the completion audit at the end of the run",
  )

  const after = readRoadmapFile(input.root)
  const finalSummary = after.error ? args.summary : Autopilot.roadmapSummaryFrom(after.json)
  const durationMs = Date.now() - started
  const metrics = recordAuditMetrics(input.root, {
    mode,
    scopeSize: scope.features.length,
    directives: countDirectives(args.rows as ScopeFeature[], scope.features),
    durationMs,
  })
  return {
    ok: ok && settled.ok && reopen.ok && settled.promoted.length === 0,
    command: verdict.command,
    head: auditHead,
    mode,
    scope,
    metrics,
    skipped: verified.skipped,
    done: finalSummary.done,
    total: finalSummary.total,
    inProgress: finalSummary.inProgress,
    exitCode: ok ? 0 : 1,
    timedOut: verified.timedOut,
    ...(interrupted ? { interrupted: true, ...(interruptedReason ? { interruptedReason } : {}) } : {}),
    output: reason,
    durationMs,
    promoted: settled.promoted,
    returned: settled.returned,
    ...(reopen.reopened.length > 0 ? { reopened: reopen.reopened } : {}),
    warnings,
  }
}

/**
 * One canonical rendering for an audit result. The `completion_audit` tool and the
 * deterministic `/completion-audit` command must not describe the same run
 * differently, so both call this.
 */
export function formatResult(
  result: AuditRun,
  input: { root?: string; build?: string; forced?: string[]; forcedSkipped?: string[] } = {},
): string {
  const scoped = result.mode === "scoped"
  const completion = result.mode === "completion"
  const lines = [
    completion
      ? `Completion audit (scoped promotion) — ${result.ok ? "PASS" : "FAIL"}${result.timedOut ? " (timeout)" : ""}`
      : scoped
        ? `Scoped completion audit (dependency boundary) — ${result.ok ? "PASS (early signal only)" : "FAIL"}${result.timedOut ? " (timeout)" : ""}`
        : `Completion audit (whole roadmap) — ${result.ok ? "PASS" : "FAIL"}${result.timedOut ? " (timeout)" : ""}`,
    ...(result.command ? [`command: ${result.command}`] : []),
    ...(result.scope
      ? [
          `mode: ${result.mode ?? "full"}`,
          `scope: ${result.scope.features.length} feature(s) — ${result.scope.reason}`,
        ]
      : []),
    ...(result.metrics
      ? [
          `directives: ${result.metrics.directives} (scope ${result.metrics.scopeSize}), runs: ${result.metrics.runs} (full ${result.metrics.fullRuns}, scoped ${result.metrics.scopedRuns}, completion ${result.metrics.completionRuns})`,
        ]
      : []),
    ...(result.codeAudit
      ? [`code audit: ${result.codeAudit.command} (${result.codeAudit.ok ? "PASS" : `FAIL exit ${result.codeAudit.exitCode}`})`]
      : []),
    ...(result.fullReport
      ? [
          result.fullReport.ok
            ? `completion audit report: ${result.fullReport.path}`
            : `completion audit report: FAIL — ${result.fullReport.error ?? "unknown error"}`,
        ]
      : []),
    ...(input.root ? [`root: ${input.root}`] : []),
    ...(result.head ? [`head: ${result.head.slice(0, 12)}`] : []),
    ...(result.exitCode !== undefined ? [`exit: ${result.exitCode}`] : []),
    ...(result.durationMs ? [`duration: ${(result.durationMs / 1000).toFixed(1)}s`] : []),
    ...(result.interrupted
      ? [`interrupted: ${result.interruptedReason ?? "the verifier did not reach a verdict"}`]
      : []),
    ...(result.wave
      ? [
          `wave: ${result.wave.processed} processed, ${result.wave.remaining} remaining${result.partial ? " (partial — the next run resumes)" : ""}`,
        ]
      : []),
    `roadmap: ${result.done}/${result.total} done`,
    ...(input.build ? [`build: ${input.build}`] : []),
    ...(result.promoted.length > 0 ? [`promoted to done: ${result.promoted.join(", ")}`] : []),
    ...(result.returned.length > 0 ? [`failed the audit (rework, stays merged): ${result.returned.join(", ")}`] : []),
    ...(result.held && result.held.length > 0
      ? [`held merged (no batch-review evidence; run \`nocowboy roadmap waive-batch --apply\`): ${result.held.join(", ")}`]
      : []),
    ...(result.reopened && result.reopened.length > 0
      ? [`re-opened a failing done feature for a fix: ${result.reopened.join(", ")}`]
      : []),
    ...(result.skipped && result.skipped.length > 0
      ? [
          "skipped directives (NOT proven by this audit):",
          ...result.skipped.map((item) => `  - ${item.id}: ${item.directive} (${item.reason})`),
        ]
      : []),
    ...(result.reviewQuality ? [renderReviewQuality(result.reviewQuality)] : []),
    ...(result.qualityTicket?.opened ? [`review-quality ticket: ${result.qualityTicket.path}`] : []),
    ...(result.warnings.length > 0 ? ["warnings:", ...result.warnings.map((item) => `  ${item}`)] : []),
    ...(result.output ? ["", "--- last output ---", tail(result.output, result.ok ? 20 : 80)] : []),
  ]
  if (scoped) {
    lines.push(
      "",
      result.ok
        ? "This scoped PASS is an early signal: nothing was promoted to done. The completion audit at the end of the run promotes merged work."
        : "The scoped boundary audit FAILED. Affected features were returned/re-opened for a fix; do not start new work.",
    )
  }
  if (completion) {
    lines.push(
      "",
      result.ok
        ? "This completion audit verified the merged work in flight and its one-hop dependents; it promoted them without sweeping the finished archive."
        : "The completion audit FAILED. Affected merged features stay merged for rework; do not start new work until it passes.",
    )
  }
  if (!result.ok && !scoped && !completion) {
    lines.push(
      "",
      "The audit FAILED. Failing items were returned/re-opened for a fix; the harness will work them.",
      "Do not mark anything done yourself, do not start the next item, and do not merge another branch.",
      "Fix the trunk (or the regressed feature), then run the audit again.",
    )
  }
  if (input.forced && input.forced.length > 0) {
    lines.push(
      "",
      `FORCED: ${input.forced.join(", ")} was still in_progress, so its own verify directives were not part of this audit.`,
    )
  }
  if (input.forcedSkipped && input.forcedSkipped.length > 0) {
    lines.push("", "Skipped directives (explicitly NOT verified):", ...input.forcedSkipped)
  }
  return lines.join("\n")
}

/**
 * Open task worktrees that are not merged/done. Their items are unfinished
 * work: completion-audit must wait until they are resumed and finished.
 */
async function worktreesBlockingAudit(root: string): Promise<string[]> {
  const listed = await TaskWorktree.status({ root })
  if (!listed.ok) return []
  // `status` reconciles, so read the plan AFTER it: a worktree whose item was
  // just returned from a false `merged` to `in_progress` must block the audit.
  const fresh = readRoadmapFile(root)
  const features = (fresh.error ? undefined : (fresh.json as { features?: unknown }))?.features
  const statusById = new Map<string, string | undefined>()
  if (Array.isArray(features)) {
    for (const feature of features) {
      if (!feature || typeof feature !== "object") continue
      const id = (feature as { id?: unknown }).id
      if (typeof id !== "string") continue
      statusById.set(id, normalizeStatus((feature as { status?: unknown }).status))
    }
  }
  return listed.items
    .filter((item) => {
      const status = statusById.get(item.id)
      if (status && ["merged", "done", "abandoned", "removed", "cancelled"].includes(status)) return false
      return true
    })
    .map((item) => item.id)
}

/**
 * The durable form of one audit attempt. Written after every attempt that
 * actually started — including an interruption — so the next session can decide
 * "this state has been tried three times" without asking the old session.
 */
export function auditAttemptFrom(result: AuditRun, mode: AuditMode, interruptedStreak: number): AuditAttempt {
  return {
    head: result.head,
    done: result.done,
    ok: result.ok,
    at: Date.now(),
    mode,
    interruptedStreak,
    promoted: result.promoted.length,
    returned: result.returned.length,
    ...(result.command ? { command: result.command } : {}),
    ...(result.interrupted ? { interrupted: true } : {}),
    ...(result.interruptedReason ? { interruptedReason: result.interruptedReason } : {}),
    ...(result.partial ? { partial: true } : {}),
    ...(result.wave ? { remaining: result.wave.remaining } : {}),
    ...(result.scope ? { scopeSize: result.scope.features.length } : {}),
    ...(result.durationMs >= 0 ? { durationMs: result.durationMs } : {}),
    buildId: BuildIdentity.id(),
  }
}

/**
 * File the P1 once per stuck state. The flag is written before the call: a dead
 * memory daemon must not turn "escalate once" into "escalate every turn" — the
 * tool output still names the cause and the cure.
 */
export function escalateStuckAudit(root: string, sessionID: string, state: AuditState, last: AuditLast): void {
  markAttemptEscalated(root, state, last)
  const reason = [
    `Completion audit is stuck at head ${state.head.slice(0, 12)}, done ${state.done}, mode ${state.mode ?? "full"}: ${last.interruptedStreak ?? 3} consecutive interruptions without a verdict.`,
    `reason: ${last.interruptedReason ?? "the verifier never reached a verdict"}`,
    "The harness stopped the automatic retry — re-running it unchanged spins. Cure: raise NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS or split the heavy verify directive into smaller commands. A new HEAD or a promotion re-arms the audit.",
  ].join("\n")
  callTool("nutausik_escalate", { severity: "P1", agent: "harness", reason }, { projectDir: root, sessionID })
    .then((result) => {
      if (!result.ok) log.warn("failed to record stuck-audit escalation", { code: result.error.code })
    })
    .catch((error) => log.warn("stuck-audit escalation rejected", { error: String(error) }))
}

/**
 * File the escalation every remediation marker asks for, once.
 *
 * `archive.ts` writes the marker (`remediation.escalation_pending`) when an item
 * blocks: a human cause on the first attach, machine work after the third
 * strategy. This is the side effect half — it names the trail and stamps
 * `escalated_at` so the next wave stays silent (ADR-024).
 */
export async function escalateRemediationPending(
  root: string,
  sessionID?: string,
  /** Test seam: the escalation transport. Defaults to the NUTAUSIK tool. */
  file: typeof callTool = callTool,
): Promise<void> {
  const merged = readRoadmapMerged(root)
  const pending: Array<{ id: string; marker: EscalationPending; record: ReturnType<typeof remediationOf> }> = (
    merged.data?.features ?? []
  ).flatMap((feature) => {
    const id = typeof feature?.id === "string" ? feature.id : ""
    if (!id) return []
    const record = remediationOf(feature)
    const marker = escalationPendingOf(feature)
    if (marker) return [{ id, marker, record }]
    // Backfill (AC7): a row blocked before ADR-024 carries a remediation record
    // and prose, but no marker. File it once, then the stamp keeps it silent.
    if (feature.status === "blocked" && record && !escalatedAtOf(feature)) {
      const kind = record.kind === "human" ? "human" : "machine"
      return [
        {
          id,
          marker: {
            kind,
            severity: kind === "human" ? "P0" : "P1",
            at: new Date().toISOString(),
            ...(typeof record.attempts === "number" ? { attempts: record.attempts } : {}),
          },
          record,
        },
      ]
    }
    return []
  })
  if (pending.length === 0) return
  const stamped: Array<{ id: string; at: string; escalationId?: string }> = []
  for (const { id, marker, record } of pending) {
    const trail = [
      marker.kind === "human"
        ? `Roadmap item \`${id}\` stopped on a human cause; the harness will not retry it.`
        : `Roadmap item \`${id}\` exhausted ${marker.attempts ?? 3} repair strategies.`,
      `kind: ${marker.kind} · severity: ${marker.severity}`,
      ...(record ? [`reason: ${record.reason}`] : []),
      ...(record?.why ? [`why: ${record.why}`] : []),
      ...(record?.strategy && record.strategy.length > 0 ? [`last strategy: ${record.strategy.join(" -> ")}`] : []),
      ...(record?.failed ?? []).slice(0, 6).map((item) => `failed: ${item.type} ${item.target}${item.kind ? ` [${item.kind}]` : ""}`),
      marker.kind === "machine"
        ? "Cure: fix the cause, or re-arm the item with a new strategy. The same retry will not run again."
        : "Cure: provide the resource or the decision, then re-arm the item.",
    ]
    try {
      const result = await file(
        "nutausik_escalate",
        { severity: marker.severity, agent: "harness", task_id: id, reason: trail.join("\n") },
        { projectDir: root, ...(sessionID ? { sessionID } : {}) },
      )
      if (!result.ok) {
        log.warn("failed to record remediation escalation", { item: id, code: result.error.code })
        continue
      }
      stamped.push({ id, at: new Date().toISOString(), ...(escalationIdOf(result.text) ? { escalationId: escalationIdOf(result.text) } : {}) })
    } catch (error) {
      log.warn("remediation escalation rejected", { item: id, error: String(error) })
    }
  }
  if (stamped.length === 0) return
  const recorded = markEscalatedInRoadmap(root, stamped)
  if (!recorded.ok) log.warn("could not stamp escalated_at", { error: recorded.error })
}

/** The escalation id from the tool's JSON, when it returns one. */
function escalationIdOf(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as { id?: unknown; escalation?: { id?: unknown } }
    const value = parsed.escalation?.id ?? parsed.id
    return typeof value === "string" && value.length > 0 ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * The harness-facing gate: run completion-audit only when it is due, no stage is in
 * progress, and the last failed attempt was at a different HEAD/done state.
 * The loop calls this; keeping the decision here makes it testable end-to-end.
 */
export async function runIfDue(input: {
  root: string
  sessionID: string
  goal: Goal | undefined
}): Promise<{ pending: boolean; ran: boolean; text: string }> {
  if (!input.goal?.roadmap) return { pending: false, ran: false, text: "" }
  // The audit is due only when merged work waits for completion-audit AND the run has
  // nothing it can start (see `auditPending`). Re-read the roadmap here so the
  // gate sees the freshest trunk, not a stale caller snapshot.
  let current = readRoadmapFile(input.root)
  let summary = current.error ? undefined : Autopilot.roadmapSummaryFrom(current.json)
  if (!summary || !auditPending(input.goal, summary)) return { pending: false, ran: false, text: "" }
  // Resume first, merge later. An open task worktree is unfinished work even
  // when the roadmap row still says `planned` (the crash hit between `worktree
  // start` and the metadata write). Auditing merged items while that work sits
  // in a worktree is exactly the wrong order: finish/resume it first.
  // `status` reconciles first, so it can also turn a false `merged` back into
  // `in_progress`; the plan must be re-read after it, or the audit decision
  // would be made from the state the reconcile just corrected.
  if (summary.inProgress.length === 0 && summary.inReview.length === 0) {
    const blocked = await worktreesBlockingAudit(input.root)
    if (blocked.length > 0) return { pending: false, ran: false, text: "" }
    current = readRoadmapFile(input.root)
    const refreshed = current.error ? undefined : Autopilot.roadmapSummaryFrom(current.json)
    if (!refreshed || !auditPending(input.goal, refreshed)) return { pending: false, ran: false, text: "" }
    summary = refreshed
  }

  // Resume and finish never run the whole archive: `--all` is an explicit
  // request (the release audit), never an implicit consequence of "nothing is
  // actionable". While work remains a boundary only needs the scoped check;
  // when nothing is actionable the completion audit verifies every merged row
  // plus its one-hop dependents and promotes the passing ones. Both are bounded
  // by the work in flight, not by the 321-feature history.
  // The same gate the manual entry points use: a promoting mode only when the
  // run has drained. `resolveAuditMode` is the single copy of that rule.
  const decision = resolveAuditMode({ actionable: summary.actionable })
  const mode: AuditMode = decision.ok ? decision.mode : "scoped"
  const headNow = head(input.root)
  // One verdict per (HEAD, done, mode). `done` must be the PLAIN done count —
  // exactly what `setAudit` stores via `result.done` — otherwise a merged item
  // makes the computed value drift from the stored one and every turn replays
  // the audit at an unchanged state. A new HEAD (any merge or fix commit)
  // re-arms it; merged items do not count as done here.
  //
  // The verdict comes from the goal OR the project-level attempt record: a
  // resumed roadmap writes a fresh goal, and without the durable record its
  // no-progress streak is lost and the same sweep restarts from zero.
  const state: AuditState = { head: headNow, done: summary.done, mode }
  const last = effectiveLast({
    root: input.root,
    goalLast: input.goal.audit,
    head: headNow,
    done: summary.done,
    mode,
  })
  if (
    !auditAttemptNeeded({
      pending: true,
      inProgress: [],
      head: headNow,
      done: summary.done,
      last,
      mode,
    })
  ) {
    // Three interruptions at one state made no progress: file the P1 once and
    // tell the human the cure instead of spawning an identical attempt.
    if (last && escalationNeeded({ recorded: latestAttempt(readAuditAttempts(input.root), state), last })) {
      escalateStuckAudit(input.root, input.sessionID, state, last)
    }
    return {
      pending: true,
      ran: false,
      text: Autopilot.auditInstruction({
        pending: true,
        merged: input.goal.mergedSinceAudit,
        last,
        manual: true,
      }),
    }
  }

  // Two-tier audit: a boundary verifies only its scope's directives and never
  // promotes; the completion sweep runs when nothing is actionable and is the
  // only promotion path.
  const metricsRun = Autopilot.metricsRunId(input.goal)
  const result = await run({
    root: input.root,
    mode,
    sessionID: input.sessionID,
    ...(metricsRun ? { run: metricsRun } : {}),
  })
  // Another process is auditing this trunk right now. Stay pending without
  // recording an attempt: the running audit owns the verdict, and a second
  // concurrent verifier would corrupt the shared build/DB/Playwright state.
  if (result.busy) {
    return {
      pending: true,
      ran: false,
      text: `COMPLETION AUDIT is already running for this project (${result.error}); wait for it to finish.`,
    }
  }
  if (result.error) {
    // Not a failing verifier — the audit could not even start (no roadmap, no
    // verifier). Fail closed, but tell the conductor the one action that can
    // unblock it: run the tool with the project's full check command.
    return {
      pending: true,
      ran: false,
      text: [
        `COMPLETION AUDIT could not run: ${result.error}`,
        "Pick the project's full verification command and run the audit yourself:",
        'completion_audit(action="run", command="<e.g. bun run test, npm test, make check>").',
        "Do not mark the stage done and do not start new work until it passes.",
      ].join("\n"),
    }
  }

  const ranMode = result.mode ?? mode
  // Count the streak against the durable record too: the first attempt after a
  // resume must continue the sequence instead of restarting at 1.
  const lastForState = effectiveLast({
    root: input.root,
    goalLast: input.goal.audit,
    head: result.head,
    done: result.done,
    mode: ranMode,
  })
  const interruptedStreak = nextInterruptedStreak({
    last: lastForState,
    head: result.head,
    done: result.done,
    mode: ranMode,
    interrupted: result.interrupted === true,
  })
  GoalService.setAudit(input.sessionID, {
    done: result.done,
    head: result.head,
    ok: result.ok,
    ...(result.command ? { command: result.command } : {}),
    ...(result.interrupted ? { interrupted: true } : {}),
    ...(result.interruptedReason ? { interruptedReason: result.interruptedReason } : {}),
    interruptedStreak,
    ...(result.partial ? { partial: true } : {}),
    mode: ranMode,
    ...(result.scope ? { scope: result.scope } : {}),
  })
  recordAuditAttempt(input.root, auditAttemptFrom(result, ranMode, interruptedStreak))
  // Metrics are per item: record only what this audit actually moved. Writing
  // the whole merged batch is how an interrupted audit looked like it had
  // failed every row it never reached.
  recordAuditOutcome({
    root: input.root,
    run: Autopilot.metricsRunId(input.goal),
    items: [...result.promoted, ...result.returned],
    ok: result.ok,
    ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
  })
  const text = (() => {
    const scope = result.scope ?? { features: [], mergedSinceLast: [], dependents: [], reason: "empty scope" }
    if (ranMode === "scoped") {
      return result.ok
        ? Autopilot.auditScopedPassedText({
            scope,
            durationMs: result.durationMs,
            directives: result.metrics?.directives ?? 0,
          })
        : Autopilot.auditScopedFailedText({
            scope,
            returned: result.returned,
            reopened: result.reopened ?? [],
            output: result.output,
            timedOut: result.timedOut,
          })
    }
    if (ranMode === "completion") {
      return result.ok
        ? Autopilot.auditCompletionPassedText({
            scope,
            promoted: result.promoted,
            returned: result.returned,
            notPromoted: scope.mergedSinceLast.filter((id) => !result.promoted.includes(id)),
            done: result.done,
            total: result.total,
            durationMs: result.durationMs,
            directives: result.metrics?.directives ?? 0,
          })
        : Autopilot.auditCompletionFailedText({
            scope,
            returned: result.returned,
            reopened: result.reopened ?? [],
            output: result.output,
            timedOut: result.timedOut,
          })
    }
    return result.ok ? Autopilot.auditPassedText(result) : Autopilot.auditFailedText(result)
  })()
  const quality = result.reviewQuality ? `\n\n${renderReviewQuality(result.reviewQuality)}` : ""
  return { pending: !result.ok, ran: true, text: `${text}${quality}` }
}
