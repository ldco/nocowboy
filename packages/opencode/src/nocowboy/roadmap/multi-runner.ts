// Opt-in multi-runner mode.
//
// The default is one coordinator with W slots. Multi-runner does not weaken
// that default and it is not "N conductors": several interchangeable processes
// share one durable item queue, write only their own worktrees, and serialize
// trunk mutations through one short lock. The plan stays single-writer.
//
// The opt-in is a config flag (`multi_runner.enabled`). It is refused unless
// the workspace-lease primitive is available for the project (a shared git
// common dir): that primitive is what makes a cross-process trunk writer
// possible, so a project without it cannot run this mode at all.
//
// Responsibilities:
//   - mode resolution and the presence gate (`modeFromConfig`);
//   - runner registration and claim heartbeats (`open` / `close`);
//   - claim/release wrappers (`claimNextItem` / `claimItem` / `releaseItem`);
//   - crash recovery and the orphan-worktree policy (`recover`);
//   - the one global merge queue, drained under the trunk lock, followed by
//     completion-audit so it covers merges from every runner (`drainMerges`).

import path from "node:path"
import { status as workspaceStatus } from "@/nocowboy/workspace/lease"
import { LockTimeout } from "@/nocowboy/workspace/file-lock"
import { clearPipelineState } from "./item-pipeline"
import * as RunnerQueue from "./runner-queue"
import { abort as abortTaskWorktree, finishQueue } from "./task-worktree"
import { Autopilot } from "@/nocowboy/session/autopilot"
import * as RoadmapAudit from "./audit"
import { resolveAuditMode, type AuditMode } from "./audit-scope"
import { FOREIGN_SECTION_WAIT_MS, trunkLockAvailable, trunkLockStatus, withTrunkLock } from "./trunk-lock"
import { clearWorkerSession } from "./worker-session"

/** The roadmap feature this mode depends on; named in every refusal. */
export const MULTI_RUNNER_DEPENDENCY = "harness-workspace-lease"
export const DEFAULT_MAX_RUNNERS = 8
export const DEFAULT_ORPHAN_POLICY = "keep" as const

export type OrphanPolicy = "keep" | "abort"

export interface MultiRunnerSettings {
  enabled: true
  /** Claim TTL (ms). */
  leaseMs: number
  /** Runner record + claim heartbeat cadence (ms). */
  heartbeatMs: number
  /** What to do with a worktree whose runner lease expired. */
  orphanPolicy: OrphanPolicy
  /** Hard cap on live runner records. */
  maxRunners: number
  /** Overrides the session id as the runner id. */
  runnerId?: string
}

export type RunnerMode =
  | { mode: "single"; reason: string }
  | { mode: "multi"; settings: MultiRunnerSettings }
  | { mode: "refused"; code: "multi_runner_refused"; error: string }

const MIN_LEASE_MS = 100
const DEFAULT_LEASE_MS = 120_000

function positive(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback
  return value >= MIN_LEASE_MS ? Math.floor(value) : fallback
}

function refused(error: string): RunnerMode {
  return { mode: "refused", code: "multi_runner_refused", error }
}

/**
 * Resolve the mode from the raw `multi_runner` config stanza.
 *
 * Absent or `enabled: false` is the default single coordinator. `enabled: true`
 * without the workspace-lease primitive (a non-git project, or a lease module
 * that cannot resolve a common dir) is a typed refusal, not a degraded start:
 * without that primitive there is no cross-process trunk writer.
 */
export function modeFromConfig(root: string, raw: unknown): RunnerMode {
  if (raw === undefined || raw === null || raw === false) {
    return { mode: "single", reason: "multi-runner is opt-in; the default is one coordinator" }
  }
  if (typeof raw !== "object") return refused("multi_runner must be an object with enabled: true.")
  const config = raw as Record<string, unknown>
  if (config.enabled !== true) {
    return { mode: "single", reason: "multi-runner is opt-in; the default is one coordinator" }
  }
  if (!trunkLockAvailable(root)) {
    return refused(
      `multi-runner needs ${MULTI_RUNNER_DEPENDENCY}: no shared git common dir was found for ${path.resolve(root)}, so a cross-process trunk writer cannot be built.`,
    )
  }
  const leaseMs = positive(config.lease_ms, DEFAULT_LEASE_MS)
  const heartbeatMs = positive(config.heartbeat_ms, Math.max(MIN_LEASE_MS, Math.floor(leaseMs / 3)))
  const maxRunners =
    typeof config.max_runners === "number" && Number.isFinite(config.max_runners) && config.max_runners >= 1
      ? Math.floor(config.max_runners)
      : DEFAULT_MAX_RUNNERS
  const orphanPolicy: OrphanPolicy = config.orphan_policy === "abort" ? "abort" : DEFAULT_ORPHAN_POLICY
  return {
    mode: "multi",
    settings: {
      enabled: true,
      leaseMs,
      // At least one heartbeat must land before the claim expires.
      heartbeatMs: Math.max(MIN_LEASE_MS, Math.min(heartbeatMs, Math.floor(leaseMs / 2))),
      orphanPolicy,
      maxRunners,
      ...(typeof config.runner_id === "string" && config.runner_id.trim() ? { runnerId: config.runner_id.trim() } : {}),
    },
  }
}

export interface OpenInput {
  root: string
  runnerId: string
  settings: MultiRunnerSettings
  now?: () => number
}

export type OpenResult =
  | { ok: true; runner: RunnerQueue.RunnerRecord }
  | { ok: false; code: "multi_runner_refused"; error: string }

interface ActiveRunner {
  root: string
  identity: RunnerQueue.RunnerIdentity
  settings: MultiRunnerSettings
  timer: ReturnType<typeof setInterval>
}

const active = new Map<string, ActiveRunner>()

function activeKey(root: string, runnerId: string): string {
  return `${path.resolve(root)}\u0000${runnerId}`
}

function refusal(error: string): OpenResult {
  return { ok: false, code: "multi_runner_refused", error }
}

/**
 * Register this process as a runner and start the heartbeat.
 *
 * Refuses when the workspace-lease primitive is unavailable, when a single
 * coordinator currently owns the trunk lease (the mode is not a second
 * conductor), or when the live-runner cap is reached. Idempotent for the same
 * runner id.
 */
export async function open(input: OpenInput): Promise<OpenResult> {
  const key = activeKey(input.root, input.runnerId)
  const running = active.get(key)
  if (running) return { ok: true, runner: RunnerQueue.registerRunner(input.root, running.identity, {
    leaseMs: running.settings.leaseMs,
    ...(input.now ? { now: input.now } : {}),
  }) }
  if (!trunkLockAvailable(input.root)) {
    return refusal(`multi-runner needs ${MULTI_RUNNER_DEPENDENCY}: no shared git common dir was found.`)
  }
  let lease
  try {
    lease = await workspaceStatus(input.root)
  } catch (error) {
    // An uninitialised lease subsystem cannot prove the trunk is free; refusing
    // is the only safe answer (the mode depends on that primitive).
    return refusal(
      `multi-runner needs ${MULTI_RUNNER_DEPENDENCY}, but the workspace lease is unavailable: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (lease.held) {
    const owner = lease.owner
    return refusal(
      `a single coordinator holds the workspace lease${owner ? ` (session ${owner.sessionID}${owner.runId ? `, run ${owner.runId}` : ""})` : ""}; stop it before starting multi-runner mode.`,
    )
  }
  const identity: RunnerQueue.RunnerIdentity = { id: input.runnerId }
  const others = RunnerQueue.listRunners(input.root, input.now ? { now: input.now } : {}).filter(
    (runner) => runner.live && runner.id !== input.runnerId,
  )
  if (others.length >= input.settings.maxRunners) {
    return refusal(
      `multi-runner already has ${others.length} live runner(s) (cap ${input.settings.maxRunners}); this runner was not registered.`,
    )
  }
  const record = RunnerQueue.registerRunner(input.root, identity, {
    leaseMs: input.settings.leaseMs,
    ...(input.now ? { now: input.now } : {}),
  })
  const timer = setInterval(() => {
    const beat = input.now ? input.now() : undefined
    const options = { leaseMs: input.settings.leaseMs, ...(beat !== undefined ? { now: () => beat } : {}) }
    if (!RunnerQueue.heartbeatRunner(input.root, input.runnerId, options)) {
      // A reclaimed record means our lease expired; stop pretending to be live.
      close(input.root, input.runnerId)
      return
    }
    const view = RunnerQueue.status(input.root, options)
    for (const claim of view.claims) {
      if (!claim.live || claim.runnerId !== input.runnerId) continue
      try {
        RunnerQueue.heartbeat(input.root, claim.item, input.runnerId, options)
      } catch {
        // Another live runner owns the item now; the claim is not ours to renew.
        continue
      }
    }
  }, input.settings.heartbeatMs)
  timer.unref?.()
  active.set(key, { root: path.resolve(input.root), identity, settings: input.settings, timer })
  return { ok: true, runner: record }
}

/** Stop heartbeating and drop the runner record. Idempotent. */
export function close(root: string, runnerId: string): void {
  const key = activeKey(root, runnerId)
  const running = active.get(key)
  if (running) {
    clearInterval(running.timer)
    active.delete(key)
  }
  RunnerQueue.removeRunner(root, runnerId)
}

/** True when this process registered `runnerId` for `root`. */
export function isOpen(root: string, runnerId: string): boolean {
  return active.has(activeKey(root, runnerId))
}

export interface ClaimNextInput {
  root: string
  runnerId: string
  settings: MultiRunnerSettings
  now?: () => number
}

/** Claim the next queued item; expired claims are returned first. */
export function claimNextItem(input: ClaimNextInput): RunnerQueue.ClaimOutcome {
  return RunnerQueue.claimNext(
    input.root,
    { id: input.runnerId },
    { leaseMs: input.settings.leaseMs, ...(input.now ? { now: input.now } : {}) },
  )
}

export type ClaimItemResult =
  | { ok: true; claim: RunnerQueue.ItemClaim }
  | { ok: false; code: "runner_claim_rejected"; error: string; owner?: RunnerQueue.ItemClaim }

/** Claim one named item; a live foreign claim is a typed rejection. */
export function claimItem(input: {
  root: string
  item: string
  runnerId: string
  settings: MultiRunnerSettings
  now?: () => number
}): ClaimItemResult {
  try {
    return {
      ok: true,
      claim: RunnerQueue.claimItem(
        input.root,
        input.item,
        { id: input.runnerId },
        { leaseMs: input.settings.leaseMs, ...(input.now ? { now: input.now } : {}) },
      ),
    }
  } catch (error) {
    if (error instanceof RunnerQueue.RunnerClaimRejected) {
      return {
        ok: false,
        code: "runner_claim_rejected",
        error: error.message,
        ...(error.owner ? { owner: error.owner } : {}),
      }
    }
    throw error
  }
}

/** Release a claim this runner owns. */
export function releaseItem(root: string, item: string, runnerId: string): boolean {
  return RunnerQueue.release(root, item, runnerId)
}

export interface RecoverInput {
  root: string
  settings: MultiRunnerSettings
  /** Test seam: replace the real worktree abort. */
  abortWorktree?: (id: string) => Promise<{ ok: boolean; error?: string }>
  now?: () => number
}

export interface OrphanOutcome {
  id: string
  action: "kept" | "aborted" | "abort-failed"
  error?: string
}

export interface RecoverResult {
  released: string[]
  orphans: OrphanOutcome[]
  deadRunners: string[]
}

/**
 * Return expired items to the queue and apply the orphan-worktree policy.
 *
 * `keep` (the default) leaves the worktree for the next claim, which resumes it
 * — the work is not lost. `abort` discards it through the same `worktree abort`
 * path the operator uses, including the worker/pipeline state, so a reclaimed
 * item starts clean.
 */
export async function recover(input: RecoverInput): Promise<RecoverResult> {
  const result = RunnerQueue.recover(input.root, {
    leaseMs: input.settings.leaseMs,
    ...(input.now ? { now: input.now } : {}),
  })
  const orphans: OrphanOutcome[] = []
  for (const id of result.orphans) {
    if (input.settings.orphanPolicy === "keep") {
      orphans.push({ id, action: "kept" })
      continue
    }
    const abort = input.abortWorktree ?? ((item: string) => abandonWorktree(input.root, item))
    const outcome = await abort(id)
    if (!outcome.ok) {
      orphans.push({ id, action: "abort-failed", ...(outcome.error ? { error: outcome.error } : {}) })
      continue
    }
    clearWorkerSession(input.root, id)
    clearPipelineState(input.root, id)
    orphans.push({ id, action: "aborted" })
  }
  return { released: result.released, orphans, deadRunners: result.deadRunners }
}

async function abandonWorktree(root: string, id: string): Promise<{ ok: boolean; error?: string }> {
  const result = await abortTaskWorktree({ root, id, reason: "orphaned runner lease expired (multi-runner recovery)" })
  return result.ok ? { ok: true } : { ok: false, error: result.error }
}

export interface MultiRunnerStatus extends RunnerQueue.RunnerQueueStatus {
  trunk: ReturnType<typeof trunkLockStatus>
}

/** Read-only status for the UI/tool: holders, runners, queue and trunk writer. */
export function status(root: string, options: { now?: () => number } = {}): MultiRunnerStatus {
  return {
    ...RunnerQueue.status(root, options.now ? { now: options.now } : {}),
    trunk: trunkLockStatus(root),
  }
}

/** Human lines appended to `worktree status`. */
export function describe(root: string): string[] {
  const view = status(root)
  const lines: string[] = []
  if (view.runners.length === 0 && view.claims.length === 0 && view.merges.length === 0) return lines
  lines.push(
    `runner queue: ${view.pending.length} pending, ${view.claims.filter((claim) => claim.live).length} held, ${view.merges.length} merge(s) queued`,
  )
  for (const claim of view.claims) {
    lines.push(
      `  ${claim.item}: ${claim.live ? "held by" : "expired claim from"} ${claim.runnerId} (pid ${claim.pid}, until ${claim.expiresAt})`,
    )
  }
  for (const orphan of view.orphans) lines.push(`  orphan worktree: ${orphan} (no live runner owns it)`)
  if (view.trunk.held) lines.push(`  trunk writer: pid ${view.trunk.owner?.pid ?? "?"}${view.trunk.owner?.runner_id ? ` (runner ${String(view.trunk.owner.runner_id)})` : ""}`)
  return lines
}

/** Append merge ids to the one global FIFO every runner drains. */
export function enqueueMerges(root: string, ids: readonly string[]): string[] {
  return RunnerQueue.enqueueMerges(root, ids)
}

export interface StackOutcome {
  ok: boolean
  merged: string[]
  failed: Array<{ id: string; report?: string }>
  conflicts?: string[]
  error?: string
  cancelled?: boolean
  timedOut?: boolean
}

export interface DrainInput {
  root: string
  settings?: MultiRunnerSettings
  now?: () => number
  /** Test seam: the stack merge. Defaults to the real merge queue. */
  finishStack?: (ids: string[]) => Promise<StackOutcome>
  /** Test seam: completion-audit. Defaults to the real roadmap audit. */
  audit?: (root: string) => Promise<{ ok: boolean; error?: string }>
}

export interface DrainResult {
  drained: boolean
  ok: boolean
  merged: string[]
  failed: string[]
  /** The `FAIL <id>` blocks for remediation, when the queue isolated a branch. */
  failures: Array<{ id: string; report?: string }>
  conflicts: string[]
  error?: string
  audit?: { ok: boolean; error?: string }
}

const EMPTY: DrainResult = { drained: false, ok: true, merged: [], failed: [], failures: [], conflicts: [] }

/**
 * Mode for the audit that runs after a merge-queue drain.
 *
 * A drain can leave startable work, so the boundary check is the default: it
 * covers every branch merged in this drain (an unaudited merged row is always
 * in the scoped set) and never promotes. Promotion belongs to the drained-run
 * completion audit. The old default — `run({ root })` resolves to `full` —
 * promoted merged rows after every merge and emptied "Awaiting completion
 * audit" mid-plan (PM4, 2026-11-14), while paying for the whole archive sweep
 * on every drain.
 */
export function drainAuditMode(root: string): AuditMode {
  const roadmap = RoadmapAudit.readRoadmapFile(root)
  if (roadmap.error) return "scoped"
  const summary = Autopilot.roadmapSummaryFrom(roadmap.json)
  const decision = resolveAuditMode({ actionable: summary.actionable })
  return decision.ok ? decision.mode : "scoped"
}

/**
 * Drain the one global merge queue under the trunk writer lock.
 *
 * Every runner enqueues into the same FIFO; the queue order is the merge order
 * across processes. The lock is what makes "only one trunk writer" true: a
 * second drain waits, then sees the already-drained queue and does nothing.
 * Completion audit runs after the merges, on the merged trunk, so it covers every
 * branch any runner merged in this drain.
 */
export async function drainMerges(input: DrainInput): Promise<DrainResult> {
  if (RunnerQueue.pendingMerges(input.root).length === 0) return EMPTY
  const runAudit =
    input.audit ??
    (async (root: string) => {
      const result = await RoadmapAudit.run({ root, mode: drainAuditMode(root) })
      return result.ok ? { ok: true } : { ok: false, ...(result.error ? { error: result.error } : {}) }
    })
  const finishStack =
    input.finishStack ?? (async (ids: string[]) => finishQueue({ root: input.root, ids }))
  try {
    return await withTrunkLock(
      input.root,
      async () => {
        // Re-read inside the lock: another runner may have drained it while we
        // waited, and the queue order must be the global order, not a snapshot.
        const ids = RunnerQueue.pendingMerges(input.root)
        if (ids.length === 0) return EMPTY
        const stack = await finishStack(ids)
        const done = [...stack.merged, ...stack.failed.map((failure) => failure.id)]
        RunnerQueue.dequeueMerges(input.root, done)
        const audit = await runAudit(input.root)
        return {
          drained: true,
          ok: stack.ok && audit.ok,
          merged: stack.merged,
          failed: stack.failed.map((failure) => failure.id),
          failures: stack.failed.map((failure) => ({ id: failure.id, ...(failure.report ? { report: failure.report } : {}) })),
          conflicts: stack.conflicts ?? [],
          ...(stack.error ? { error: stack.error } : {}),
          audit,
        }
      },
      {
        // The drain runs the merge stack and the audit under the lock: a
        // foreign caller may legitimately wait through that whole section.
        timeoutMs: FOREIGN_SECTION_WAIT_MS,
        ...(input.settings ? { runnerId: input.settings.runnerId } : {}),
      },
    )
  } catch (error) {
    if (error instanceof LockTimeout) {
      // A long audit/finish owns the trunk: the queue stays durable for the
      // next drain instead of being reported as a merge failure.
      return { drained: false, ok: false, merged: [], failed: [], failures: [], conflicts: [], error: error.message }
    }
    throw error
  }
}
