// Per-item roadmap metrics.
//
// A roadmap run is a batch of items that each pass through the same phases:
// claim -> worker -> review -> approve -> merge -> audit. The logs have a
// duration per shell command, but no aggregate per item, so questions like
// "how long did review take", "where is the idle time", "does width 8 actually
// help" could only be answered by belief. This module records every phase of
// every item durably and derives the run summary the width benchmark needs.
//
// Design rules:
//   - A missing phase is explicit: `not_run` (may still happen) or `skipped`
//     (will never happen). It is never reported as a 0 ms duration.
//   - Storage is keyed by (run, item): one JSON file per run, one record per
//     item, written atomically. Items from different runs cannot mix.
//   - Recording never breaks the roadmap operation: a metrics write failure is
//     logged and swallowed, because code work must not fail on telemetry.
//   - Free-form text is redacted before it is persisted: no secrets, no email,
//     no home directory names, no bearer tokens.

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { createHash, randomBytes } from "node:crypto"
import { loadReviewQuality, renderReviewQuality, summarizeReviewQuality } from "./review-quality"

export const METRICS_VERSION = 1

/** Phases of one roadmap item, in lifecycle order. */
export const PHASES = ["claimed", "worker", "review", "approve", "merge", "audit"] as const
export type Phase = (typeof PHASES)[number]

/**
 * `not_run` — not reached yet (may still happen).
 * `running` — started, no end recorded yet.
 * `done`    — completed; the duration is measured.
 * `skipped` — will never happen for this item (e.g. review of an aborted item).
 * `failed`  — attempted and failed; the duration is measured but excluded from
 *             the throughput percentiles (failure latency is not work latency).
 */
export const PHASE_STATES = ["not_run", "running", "done", "skipped", "failed"] as const
export type PhaseState = (typeof PHASE_STATES)[number]

export interface PhaseTiming {
  state: PhaseState
  /** ISO-8601, or null when the phase did not start. */
  start: string | null
  /** ISO-8601, or null when the phase has not ended. */
  end: string | null
}

export interface TokenUsage {
  input: number
  output: number
  total: number
}

/** Kinds of time an item spends waiting instead of working. */
export const WAIT_KINDS = ["heavy", "provider", "environment"] as const
export type WaitKind = (typeof WAIT_KINDS)[number]

export interface WaitRecord {
  kind: WaitKind
  /** What waited: the command, the subagent, or the e2e lease. */
  label: string
  ms: number
  /** ISO-8601, so a wait can be placed on the run timeline. */
  at: string
}

export interface ItemMetrics {
  run: string
  item: string
  /** Merge attempts for this item in this run (starts at 0). */
  attempt: number
  /** Roadmap status at the last update. */
  status: string
  /** Why the item is blocked/abandoned; redacted. Null when not blocked. */
  blockedReason: string | null
  phases: Record<Phase, PhaseTiming>
  /** Token usage when the harness attached it; null means unavailable. */
  tokens: TokenUsage | null
  /**
   * Recorded waits (heavy-command slot, provider bucket, e2e environment).
   * Unlike phases these are instantaneous facts, so a missing list is `[]`,
   * never an ambiguous phase gap. Capped to bound the run file.
   */
  waits: WaitRecord[]
  updatedAt: string
}

export interface PhaseUpdate {
  phase: Phase
  state: PhaseState
  /** Epoch milliseconds; defaults to `Date.now()`. */
  at?: number
  /** Increment this item's merge attempt counter (finish retry). */
  incrementAttempt?: boolean
  /** Absolute status, when the caller knows it. */
  status?: string
  /** Free-form reason; redacted before it is written. */
  blockedReason?: string | null
  tokens?: TokenUsage | null
}

export interface ItemPhaseEvent extends PhaseUpdate {
  run: string
  item: string
}

/**
 * The phase writes a reviewer's verdict implies.
 *
 * The verdict tool writes the review section, the review-quality log and the
 * merge queue, but it recorded no phase at all, so `roadmap metrics` showed
 * review/approve as "not run" and an item could be merged while the report said
 * nothing was approved. Measured 2026-11-25: 8 merged items, `approve 0`,
 * `items 0 completed` — a report that contradicts the artifacts, which is worse
 * than no report.
 */
export function verdictPhaseUpdates(verdict: "APPROVED" | "REJECTED"): PhaseUpdate[] {
  // A rejection ends the review phase without approving anything: the same
  // worker resumes, so the row is back to in_progress rather than waiting.
  if (verdict === "REJECTED") {
    return [{ phase: "review", state: "failed", status: "in_progress", blockedReason: "reviewer rejected the item" }]
  }
  return [
    { phase: "review", state: "done", status: "in_review" },
    { phase: "approve", state: "done", status: "in_review" },
  ]
}

export class MetricsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "MetricsError"
  }
}

// ── Redaction ──────────────────────────────────────────────────────────────

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g
const HOME_DIR = /(\/(?:home|Users)\/)[^/\s]+/g
const SECRET_ASSIGNMENT =
  /\b([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|APIKEY|API_KEY|PRIVATE_KEY|ACCESS_KEY)[A-Za-z0-9_]*)\s*[=:]\s*\S+/gi
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi
const LONG_TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g

/**
 * Remove PII and credentials from free-form text before it reaches the store.
 * Metrics must be safe to copy into a benchmark report.
 */
export function redactSensitive(value: string): string {
  return value
    .replace(SECRET_ASSIGNMENT, (_match, key: string) => `${key}=[redacted]`)
    .replace(BEARER, "Bearer [redacted]")
    .replace(EMAIL, "[redacted-email]")
    .replace(HOME_DIR, "$1[redacted-user]")
    .replace(LONG_TOKEN, "[redacted-token]")
}

// ── Records ────────────────────────────────────────────────────────────────

function iso(at: number): string {
  return new Date(at).toISOString()
}

export function emptyPhases(): Record<Phase, PhaseTiming> {
  return Object.fromEntries(
    PHASES.map((phase) => [phase, { state: "not_run" as const, start: null, end: null }]),
  ) as Record<Phase, PhaseTiming>
}

/**
 * Stable run id: sortable timestamp plus randomness. Safe as a file name and
 * free of project/user data.
 */
export function createRunId(now: number = Date.now()): string {
  return `run-${now}-${randomBytes(3).toString("hex")}`
}

/** Run ids become file names; refuse anything that could escape the directory. */
export function validateRunId(run: string): string {
  const value = typeof run === "string" ? run.trim() : ""
  if (!value) throw new MetricsError("metrics run id must be non-empty")
  if (value.length > 128) throw new MetricsError("metrics run id is too long")
  if (!/^[A-Za-z0-9._-]+$/.test(value) || value === "." || value === "..") {
    throw new MetricsError(`invalid metrics run id: ${JSON.stringify(run)}`)
  }
  return value
}

export function newItemMetrics(run: string, item: string, at: number = Date.now(), status = "in_progress"): ItemMetrics {
  if (!item.trim()) throw new MetricsError("item metrics requires a non-empty item id")
  return {
    run: validateRunId(run),
    item,
    attempt: 0,
    status,
    blockedReason: null,
    phases: emptyPhases(),
    tokens: null,
    waits: [],
    updatedAt: iso(at),
  }
}

/**
 * Apply one phase update to an item record. Pure.
 *
 * `done` is idempotent: recording a second completion keeps the first end, so a
 * re-attached worktree or a retried tool call cannot inflate a phase duration.
 * `running` after a completed/failed attempt starts a new attempt; `running`
 * while already running keeps the original start.
 */
export function applyPhaseUpdate(record: ItemMetrics, update: PhaseUpdate, at: number = update.at ?? Date.now()): ItemMetrics {
  const current = record.phases[update.phase]
  if (!current) throw new MetricsError(`unknown metrics phase: ${String(update.phase)}`)
  let next: PhaseTiming
  switch (update.state) {
    case "done":
    case "failed": {
      if (update.state === "done" && current.state === "done" && current.start && current.end) {
        next = current
      } else {
        // A running attempt keeps its start; a retry after a failed attempt
        // measures from that failure (time to recover), and a fresh phase
        // starts now.
        const start =
          current.state === "running" && current.start
            ? current.start
            : current.state === "failed" && current.end
              ? current.end
              : iso(at)
        next = { state: update.state, start, end: iso(at) }
      }
      break
    }
    case "running":
      next =
        current.state === "running" && current.start
          ? { state: "running", start: current.start, end: null }
          : { state: "running", start: iso(at), end: null }
      break
    case "skipped":
    case "not_run":
      next = { state: update.state, start: null, end: null }
      break
  }
  const phases = { ...record.phases, [update.phase]: next }
  const attempt = update.incrementAttempt ? record.attempt + 1 : record.attempt
  const status = update.status ?? record.status
  const blockedReason =
    update.blockedReason === undefined
      ? record.blockedReason
      : update.blockedReason === null
        ? null
        : truncateReason(redactSensitive(update.blockedReason))
  return {
    ...record,
    phases,
    attempt,
    status,
    blockedReason,
    ...(update.tokens !== undefined ? { tokens: update.tokens === null ? null : validateTokens(update.tokens) } : {}),
    updatedAt: iso(at),
  }
}

function validateTokens(tokens: TokenUsage): TokenUsage {
  for (const key of ["input", "output", "total"] as const) {
    const value = tokens[key]
    if (!Number.isInteger(value) || value < 0) {
      throw new MetricsError(`token usage ${key} must be a non-negative integer`)
    }
  }
  return { input: tokens.input, output: tokens.output, total: tokens.total }
}

export const MAX_WAITS_PER_ITEM = 200

function validateWaits(value: unknown, item: string): WaitRecord[] {
  // Older records (and a record written before the governor existed) have no
  // waits: an absent list is empty, not corrupt. Explicitly malformed waits are
  // rejected so the status surface never prints a NaN wait.
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new MetricsError(`item "${item}" waits must be an array`)
  if (value.length > MAX_WAITS_PER_ITEM * 2) throw new MetricsError(`item "${item}" has too many waits`)
  return value.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new MetricsError(`item "${item}" wait #${index} must be an object`)
    }
    const wait = entry as Record<string, unknown>
    if (!(WAIT_KINDS as readonly string[]).includes(String(wait.kind))) {
      throw new MetricsError(`item "${item}" wait #${index} has an invalid kind: ${String(wait.kind)}`)
    }
    const label = typeof wait.label === "string" ? wait.label.trim() : ""
    if (!label) throw new MetricsError(`item "${item}" wait #${index} requires a label`)
    if (label.length > 300) throw new MetricsError(`item "${item}" wait #${index} label is too long`)
    if (!isCount(wait.ms)) throw new MetricsError(`item "${item}" wait #${index} requires a non-negative integer ms`)
    if (!isIso(wait.at)) throw new MetricsError(`item "${item}" wait #${index} requires an ISO-8601 at`)
    return { kind: wait.kind as WaitKind, label, ms: wait.ms as number, at: wait.at as string }
  })
}

/** Append one wait, dropping the oldest when the cap is reached. Pure. */
export function appendWait(record: ItemMetrics, update: { kind: WaitKind; label: string; ms: number; at: number }): ItemMetrics {
  const waits = [
    ...record.waits,
    {
      kind: update.kind,
      // A command line can carry a bearer token; the run file is a report.
      label: redactSensitive(update.label).slice(0, 300),
      ms: Math.max(0, Math.round(update.ms)),
      at: iso(update.at),
    },
  ]
  return { ...record, waits: waits.slice(-MAX_WAITS_PER_ITEM), updatedAt: iso(update.at) }
}

const TERMINAL_STATUSES = new Set(["done", "merged", "abandoned", "removed", "cancelled"])

/**
 * Finish an item. A terminal status makes every phase that can no longer run
 * explicit instead of leaving an ambiguous `not_run`:
 *   - merged/done keep `audit` pending when it has not run yet;
 *   - blocked/abandoned/removed/cancelled turn remaining phases into `skipped`
 *     and a running phase into `failed` (it ended without completing).
 */
export function completeItem(
  record: ItemMetrics,
  status: string,
  blockedReason: string | null = null,
  at: number = Date.now(),
): ItemMetrics {
  const phases = { ...record.phases }
  if (status !== "merged" && status !== "done") {
    for (const phase of PHASES) {
      const timing = phases[phase]
      if (timing.state === "not_run") phases[phase] = { state: "skipped", start: null, end: null }
      else if (timing.state === "running") phases[phase] = { state: "failed", start: timing.start ?? iso(at), end: iso(at) }
    }
  }
  return {
    ...record,
    phases,
    status,
    blockedReason: blockedReason === null ? record.blockedReason : truncateReason(redactSensitive(blockedReason)),
    updatedAt: iso(at),
  }
}

// ── Validation ─────────────────────────────────────────────────────────────

function isIso(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && Number.isFinite(Date.parse(value))
}

/** Bound a free-form reason so a runaway error cannot bloat the run file. */
function truncateReason(value: string): string {
  return value.length <= 2000 ? value : `${value.slice(0, 1997)}...`
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
}

/** Validate one persisted item record. Throws `MetricsError` on a breach. */
export function validateItemMetrics(value: unknown): ItemMetrics {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new MetricsError("item metrics must be an object")
  }
  const record = value as Record<string, unknown>
  const allowed = new Set([
    "run",
    "item",
    "attempt",
    "status",
    "blockedReason",
    "phases",
    "tokens",
    "waits",
    "updatedAt",
  ])
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) throw new MetricsError(`item metrics has an unknown field: ${key}`)
  }
  const run = validateRunId(typeof record.run === "string" ? record.run : "")
  const item = typeof record.item === "string" ? record.item.trim() : ""
  if (!item) throw new MetricsError("item metrics requires a non-empty item id")
  if (item.length > 200) throw new MetricsError(`item metrics item id is too long: ${item.length}`)
  if (!isCount(record.attempt)) throw new MetricsError(`item "${item}" requires a non-negative integer attempt`)
  const status = typeof record.status === "string" ? record.status.trim() : ""
  if (!status) throw new MetricsError(`item "${item}" requires a non-empty status`)
  if (status.length > 120) throw new MetricsError(`item "${item}" status is too long`)
  if (record.blockedReason !== null && typeof record.blockedReason !== "string") {
    throw new MetricsError(`item "${item}" blockedReason must be a string or null`)
  }
  if (typeof record.blockedReason === "string" && record.blockedReason.length > 2000) {
    throw new MetricsError(`item "${item}" blockedReason is too long`)
  }
  if (!record.phases || typeof record.phases !== "object" || Array.isArray(record.phases)) {
    throw new MetricsError(`item "${item}" requires a phases object`)
  }
  const rawPhases = record.phases as Record<string, unknown>
  for (const key of Object.keys(rawPhases)) {
    if (!(PHASES as readonly string[]).includes(key)) {
      throw new MetricsError(`item "${item}" has an unknown phase: ${key}`)
    }
  }
  const phases = emptyPhases()
  for (const phase of PHASES) {
    const raw = rawPhases[phase]
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new MetricsError(`item "${item}" is missing phase "${phase}"`)
    }
    const timing = raw as Record<string, unknown>
    if (!(PHASE_STATES as readonly string[]).includes(String(timing.state))) {
      throw new MetricsError(`item "${item}" phase "${phase}" has an invalid state: ${String(timing.state)}`)
    }
    const state = timing.state as PhaseState
    const start = timing.start
    const end = timing.end
    if (start !== null && !isIso(start)) throw new MetricsError(`item "${item}" phase "${phase}" has an invalid start`)
    if (end !== null && !isIso(end)) throw new MetricsError(`item "${item}" phase "${phase}" has an invalid end`)
    if (state === "done" || state === "failed") {
      if (!start || !end) throw new MetricsError(`item "${item}" phase "${phase}" must have start and end when ${state}`)
      if (Date.parse(end) < Date.parse(start)) {
        throw new MetricsError(`item "${item}" phase "${phase}" ends before it starts`)
      }
    } else if (state === "running") {
      if (!start) throw new MetricsError(`item "${item}" phase "${phase}" must have a start when running`)
      if (end !== null) throw new MetricsError(`item "${item}" phase "${phase}" cannot have an end when running`)
    } else if (start !== null || end !== null) {
      throw new MetricsError(`item "${item}" phase "${phase}" cannot have timestamps when ${state}`)
    }
    phases[phase] = { state, start: (start as string | null) ?? null, end: (end as string | null) ?? null }
  }
  let tokens: TokenUsage | null = null
  if (record.tokens !== null) {
    if (!record.tokens || typeof record.tokens !== "object" || Array.isArray(record.tokens)) {
      throw new MetricsError(`item "${item}" tokens must be an object or null`)
    }
    tokens = validateTokens(record.tokens as TokenUsage)
  }
  if (!isIso(record.updatedAt)) throw new MetricsError(`item "${item}" requires an ISO-8601 updatedAt`)
  const waits = validateWaits(record.waits, item)
  return {
    run,
    item,
    attempt: record.attempt as number,
    status,
    blockedReason: (record.blockedReason as string | null) ?? null,
    phases,
    tokens,
    waits,
    updatedAt: record.updatedAt as string,
  }
}

// ── Stores ─────────────────────────────────────────────────────────────────

export interface ItemMetricsStore {
  loadRun(run: string): ItemMetrics[]
  saveRun(run: string, items: readonly ItemMetrics[]): void
  listRuns(): string[]
  /**
   * Atomic load-modify-write of one item. The file store serializes it with a
   * per-item lock so parallel workers cannot lose each other's phase updates.
   */
  updateItem?(run: string, item: string, change: (record: ItemMetrics) => ItemMetrics, at: number): ItemMetrics
}

function cloneItem(item: ItemMetrics): ItemMetrics {
  return {
    ...item,
    phases: Object.fromEntries(PHASES.map((phase) => [phase, { ...item.phases[phase] }])) as Record<Phase, PhaseTiming>,
    tokens: item.tokens ? { ...item.tokens } : null,
    waits: item.waits.map((wait) => ({ ...wait })),
  }
}

/** In-memory store for tests and one-shot reports. */
export function createMemoryItemMetricsStore(seed: readonly ItemMetrics[] = []): ItemMetricsStore {
  const runs = new Map<string, ItemMetrics[]>()
  for (const item of seed) {
    const list = runs.get(item.run) ?? []
    list.push(cloneItem(item))
    runs.set(item.run, list)
  }
  return {
    loadRun: (run) => (runs.get(validateRunId(run)) ?? []).map(cloneItem),
    saveRun: (run, items) => {
      const id = validateRunId(run)
      const seen = new Set<string>()
      const next = items.map((item) => {
        if (item.run !== id) throw new MetricsError(`item "${item.item}" belongs to run "${item.run}", not "${id}"`)
        if (seen.has(item.item)) throw new MetricsError(`duplicate item "${item.item}" in run "${id}"`)
        seen.add(item.item)
        return cloneItem(item)
      })
      runs.set(id, next)
    },
    updateItem: (run, item, change, at) => {
      const id = validateRunId(run)
      const list = runs.get(id) ?? []
      const index = list.findIndex((entry) => entry.item === item)
      const current = index >= 0 ? list[index] : newItemMetrics(id, item, at)
      const updated = change(current)
      if (index >= 0) list[index] = updated
      else list.push(updated)
      runs.set(id, list)
      return updated
    },
    listRuns: () => [...runs.keys()].sort(),
  }
}

/** Default metrics directory for a project. */
export function defaultMetricsDir(root: string = process.cwd()): string {
  return join(root, ".nocowboy", "metrics")
}

function runDir(directory: string, run: string): string {
  return join(directory, validateRunId(run))
}

/**
 * A filesystem-safe file per item. The hash suffix keeps two ids that sanitize
 * to the same readable prefix apart; the file still embeds the real item id.
 */
function itemFileName(item: string): string {
  const safe = item.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "item"
  const hash = createHash("sha1").update(item).digest("hex").slice(0, 8)
  return `${safe}-${hash}.json`
}

const LOCK_STALE_MS = 10_000
const LOCK_WAIT_MS = 5_000
const SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4))

function sleepSync(ms: number): void {
  // Bun provides a synchronous sleep; the Atomics fallback keeps the module
  // usable under plain Node. Both are only reached under lock contention.
  if (typeof Bun !== "undefined" && typeof Bun.sleepSync === "function") Bun.sleepSync(ms)
  else Atomics.wait(SLEEP_ARRAY, 0, 0, ms)
}

/**
 * A short-lived exclusive lock next to the item file. Phase writes are tiny,
 * so contention is milliseconds; the wait exists to make two harness processes
 * (not just two tool calls) serialize instead of losing an update.
 */
function withFileLock(path: string, action: () => void): void {
  const started = Date.now()
  for (;;) {
    try {
      const fd = openSync(path, "wx")
      closeSync(fd)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
    try {
      if (Date.now() - statSync(path).mtimeMs > LOCK_STALE_MS) {
        unlinkSync(path)
        continue
      }
    } catch {
      // The lock vanished between open and stat: retry immediately.
    }
    if (Date.now() - started > LOCK_WAIT_MS) throw new MetricsError(`metrics write lock timed out: ${path}`)
    sleepSync(5)
  }
  try {
    action()
  } finally {
    try {
      unlinkSync(path)
    } catch {
      // Another process already cleaned up a stale lock.
    }
  }
}

function writeAtomic(path: string, text: string): void {
  const temporary = `${path}.tmp-${process.pid}`
  writeFileSync(temporary, text, "utf-8")
  renameSync(temporary, path)
}

/**
 * JSON file store: one directory per run, one file per item.
 *
 * Keying is `(run, item)` twice over: the directory is the run, the item file
 * embeds and validates both ids. A per-item lock plus write-then-rename means
 * parallel workers updating different items cannot lose each other's writes,
 * and a crash cannot truncate an item record.
 */
export function createFileItemMetricsStore(directory: string): ItemMetricsStore {
  const readItem = (path: string, run: string): ItemMetrics => {
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(path, "utf-8"))
    } catch (error) {
      throw new MetricsError(`invalid metrics item file ${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
    const item = validateItemMetrics(parsed)
    if (item.run !== run) throw new MetricsError(`item "${item.item}" belongs to run "${item.run}", not "${run}"`)
    return item
  }
  return {
    loadRun: (run) => {
      const id = validateRunId(run)
      const dir = runDir(directory, id)
      if (!existsSync(dir)) return []
      const items: ItemMetrics[] = []
      const seen = new Set<string>()
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(".json") || name.includes(".tmp-")) continue
        const item = readItem(join(dir, name), id)
        if (seen.has(item.item)) throw new MetricsError(`duplicate item "${item.item}" in run "${id}"`)
        seen.add(item.item)
        items.push(item)
      }
      return items.sort((a, b) => (a.item < b.item ? -1 : a.item > b.item ? 1 : 0))
    },
    saveRun: (run, items) => {
      const id = validateRunId(run)
      const dir = runDir(directory, id)
      const seen = new Set<string>()
      const expected = new Set<string>()
      for (const item of items) {
        // Validate on write so a file that cannot be read back is never
        // created: the store is the durable contract, not a scratch buffer.
        const valid = validateItemMetrics(item)
        if (valid.run !== id) throw new MetricsError(`item "${valid.item}" belongs to run "${valid.run}", not "${id}"`)
        if (seen.has(valid.item)) throw new MetricsError(`duplicate item "${valid.item}" in run "${id}"`)
        seen.add(valid.item)
        const name = itemFileName(valid.item)
        expected.add(name)
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
        writeAtomic(join(dir, name), `${JSON.stringify(valid, null, 2)}\n`)
      }
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      // A bulk save is a snapshot: drop records that are no longer in it.
      for (const name of readdirSync(dir)) {
        if (name.endsWith(".json") && !name.includes(".tmp-") && !expected.has(name)) {
          try {
            unlinkSync(join(dir, name))
          } catch {
            // A concurrent writer may have removed it first.
          }
        }
      }
    },
    updateItem: (run, item, change, at) => {
      const id = validateRunId(run)
      if (!item.trim()) throw new MetricsError("item metrics requires a non-empty item id")
      const dir = runDir(directory, id)
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      const path = join(dir, itemFileName(item))
      let updated: ItemMetrics | undefined
      withFileLock(`${path}.lock`, () => {
        const current = existsSync(path) ? readItem(path, id) : newItemMetrics(id, item, at)
        if (current.item !== item) throw new MetricsError(`metrics file for "${current.item}" was read for "${item}"`)
        updated = change(current)
        writeAtomic(path, `${JSON.stringify(validateItemMetrics(updated), null, 2)}\n`)
      })
      if (!updated) throw new MetricsError(`item metrics update for "${item}" produced no record`)
      return updated
    },
    listRuns: () => {
      if (!existsSync(directory)) return []
      return readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .filter((name) => {
          try {
            validateRunId(name)
            return true
          } catch {
            return false
          }
        })
        .sort()
    },
  }
}

// ── Sink ───────────────────────────────────────────────────────────────────

export interface MetricsSink {
  readonly run: string
  record(update: PhaseUpdate & { item: string }): void
  /** Record a wait segment (heavy slot, provider bucket, e2e environment). */
  recordWait(update: { item: string; kind: WaitKind; label: string; ms: number; at?: number }): void
  complete(input: { item: string; status: string; blockedReason?: string | null; at?: number }): void
}

export interface MetricsSinkOptions {
  run: string
  store: ItemMetricsStore
  now?: () => number
  /** Diagnostics sink; a metrics failure must never fail the operation. */
  log?: (message: string) => void
}

function mutateRun(
  store: ItemMetricsStore,
  run: string,
  item: string,
  change: (record: ItemMetrics) => ItemMetrics,
  at: number,
): void {
  if (store.updateItem) {
    store.updateItem(run, item, change, at)
    return
  }
  // Fallback for stores without an atomic single-item update (tests only).
  const items = store.loadRun(run)
  const index = items.findIndex((entry) => entry.item === item)
  if (index >= 0) items[index] = change(items[index])
  else items.push(change(newItemMetrics(run, item, at)))
  store.saveRun(run, items)
}

/** A sink bound to one run. Phase writes are merged into the run's file. */
export function createMetricsSink(options: MetricsSinkOptions): MetricsSink {
  const run = validateRunId(options.run)
  const now = options.now ?? Date.now
  const log = options.log ?? (() => {})
  const safe = (action: () => void) => {
    try {
      action()
    } catch (error) {
      log(`metrics write failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return {
    run,
    record: (update) =>
      safe(() => {
        const at = update.at ?? now()
        mutateRun(
          options.store,
          run,
          update.item,
          (record) => applyPhaseUpdate(record, update, at),
          at,
        )
      }),
    recordWait: (update) =>
      safe(() => {
        const at = update.at ?? now()
        mutateRun(
          options.store,
          run,
          update.item,
          (record) => appendWait(record, { kind: update.kind, label: update.label, ms: update.ms, at }),
          at,
        )
      }),
    complete: (input) =>
      safe(() => {
        const at = input.at ?? now()
        mutateRun(
          options.store,
          run,
          input.item,
          (record) => completeItem(record, input.status, input.blockedReason ?? null, at),
          at,
        )
      }),
  }
}

/** Sink persisting to `<root>/.nocowboy/metrics` for one run. */
export function createFileMetricsSink(input: { root: string; run: string; now?: () => number; log?: (message: string) => void }): MetricsSink {
  return createMetricsSink({
    run: input.run,
    store: createFileItemMetricsStore(defaultMetricsDir(input.root)),
    ...(input.now ? { now: input.now } : {}),
    ...(input.log ? { log: input.log } : {}),
  })
}

// ── Audit integration ──────────────────────────────────────────────────────

/**
 * Record the outcome of completion-audit for the items the audit actually MOVED
 * (`promoted` + `returned`), never for the whole merged batch. An interrupted
 * wave verifies only part of its scope; recording `summary.merged` would mark
 * rows it never reached as failed. A PASS promotes the item to done; a FAIL
 * returns it to in_progress with an explicit reason. Persisted output is never
 * stored (it may contain paths).
 */
export function recordAuditOutcome(input: {
  root: string
  run: string | undefined
  items: readonly string[]
  ok: boolean
  /** Verifier runtime; makes audit a measured span instead of an instant. */
  durationMs?: number
  store?: ItemMetricsStore
  at?: number
  log?: (message: string) => void
}): void {
  if (!input.run || input.items.length === 0) return
  const at = input.at ?? Date.now()
  const startedAt = input.durationMs !== undefined && input.durationMs >= 0 ? at - input.durationMs : at
  const sink = createMetricsSink({
    run: input.run,
    store: input.store ?? createFileItemMetricsStore(defaultMetricsDir(input.root)),
    now: () => at,
    ...(input.log ? { log: input.log } : {}),
  })
  for (const item of input.items) {
    sink.record({ item, phase: "audit", state: "running", at: startedAt })
    sink.record({
      item,
      phase: "audit",
      state: input.ok ? "done" : "failed",
      status: input.ok ? "done" : "in_progress",
      blockedReason: input.ok ? null : "completion-audit failed",
      at,
    })
    if (input.ok) sink.complete({ item, status: "done", at })
  }
}

// ── Summary ────────────────────────────────────────────────────────────────

export interface PhaseStats {
  phase: Phase
  /** Completed phases with a measured duration. Percentiles use this set. */
  samples: number
  done: number
  failed: number
  running: number
  skipped: number
  notRun: number
  p50Ms: number | null
  p90Ms: number | null
  /** Sum of completed durations; null when nothing completed. */
  totalMs: number | null
}

export interface WaitStats {
  totalMs: number
  heavyMs: number
  providerMs: number
  environmentMs: number
  samples: number
}

export interface RunSummary {
  run: string
  items: number
  /** Items merged or done (progress the throughput counts). */
  completed: number
  /** Items still open (in progress or blocked). */
  active: number
  startedAt: string | null
  endedAt: string | null
  wallMs: number | null
  /** Completed items per hour over the recorded wall time. */
  throughputPerHour: number | null
  /** Recorded governor waits; time the run spent queued, not working. */
  waits: WaitStats
  phases: PhaseStats[]
  /**
   * Slowest phase per item (largest p50), which is where work actually waits.
   * Using p50 rather than the sum avoids double counting a batch-level span
   * such as audit, which is repeated on every merged item of the batch.
   */
  bottleneck: { phase: Phase; p50Ms: number; share: number } | null
}

/** Nearest-rank percentile (p in 0..100); null when there are no values. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null
  if (!Number.isFinite(p)) return null
  const sorted = [...values].sort((a, b) => a - b)
  if (p <= 0) return sorted[0]
  if (p >= 100) return sorted[sorted.length - 1]
  const rank = Math.ceil((p / 100) * sorted.length)
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]
}

function phaseDuration(timing: PhaseTiming): number | null {
  if (!timing.start || !timing.end) return null
  const duration = Date.parse(timing.end) - Date.parse(timing.start)
  return Number.isFinite(duration) && duration >= 0 ? duration : null
}

function summarizeWaits(items: readonly ItemMetrics[]): WaitStats {
  const stats: WaitStats = { totalMs: 0, heavyMs: 0, providerMs: 0, environmentMs: 0, samples: 0 }
  for (const item of items) {
    for (const wait of item.waits) {
      stats.totalMs += wait.ms
      stats.samples += 1
      if (wait.kind === "heavy") stats.heavyMs += wait.ms
      else if (wait.kind === "provider") stats.providerMs += wait.ms
      else stats.environmentMs += wait.ms
    }
  }
  return stats
}

export function summarizeRun(items: readonly ItemMetrics[]): RunSummary {
  const run = items[0]?.run ?? ""
  const completed = items.filter((item) => item.status === "done" || item.status === "merged" || item.phases.merge.state === "done").length
  const active = items.filter(
    (item) => !TERMINAL_STATUSES.has(item.status) && !(item.status === "done" || item.status === "merged"),
  ).length
  const starts: number[] = []
  const ends: number[] = []
  for (const item of items) {
    for (const phase of PHASES) {
      const timing = item.phases[phase]
      if (timing.start) starts.push(Date.parse(timing.start))
      if (timing.end) ends.push(Date.parse(timing.end))
    }
    if (Number.isFinite(Date.parse(item.updatedAt))) {
      if (starts.length === 0) starts.push(Date.parse(item.updatedAt))
      ends.push(Date.parse(item.updatedAt))
    }
  }
  const startedAtMs = starts.length > 0 ? Math.min(...starts) : null
  const endedAtMs = ends.length > 0 ? Math.max(...ends) : startedAtMs
  const wallMs = startedAtMs !== null && endedAtMs !== null ? Math.max(0, endedAtMs - startedAtMs) : null
  const throughputPerHour = wallMs !== null && wallMs > 0 ? completed / (wallMs / 3_600_000) : completed > 0 ? null : 0

  const phases: PhaseStats[] = PHASES.map((phase) => {
    const counts = { done: 0, failed: 0, running: 0, skipped: 0, not_run: 0 }
    const durations: number[] = []
    for (const item of items) {
      const timing = item.phases[phase]
      counts[timing.state] += 1
      if (timing.state === "done") {
        const duration = phaseDuration(timing)
        if (duration !== null) durations.push(duration)
      }
    }
    const totalMs = durations.length > 0 ? durations.reduce((sum, value) => sum + value, 0) : null
    return {
      phase,
      samples: durations.length,
      done: counts.done,
      failed: counts.failed,
      running: counts.running,
      skipped: counts.skipped,
      notRun: counts.not_run,
      p50Ms: percentile(durations, 50),
      p90Ms: percentile(durations, 90),
      totalMs,
    }
  })

  const p50Total = phases.reduce((sum, stats) => sum + (stats.p50Ms ?? 0), 0)
  let bottleneck: RunSummary["bottleneck"] = null
  for (const stats of phases) {
    if (stats.p50Ms === null || stats.p50Ms <= 0) continue
    const current: RunSummary["bottleneck"] = bottleneck
    if (current === null) {
      bottleneck = { phase: stats.phase, p50Ms: stats.p50Ms, share: p50Total > 0 ? stats.p50Ms / p50Total : 0 }
      continue
    }
    if (
      stats.p50Ms > current.p50Ms ||
      (stats.p50Ms === current.p50Ms &&
        (stats.p90Ms ?? 0) > (phases.find((entry) => entry.phase === current.phase)?.p90Ms ?? 0))
    ) {
      bottleneck = { phase: stats.phase, p50Ms: stats.p50Ms, share: p50Total > 0 ? stats.p50Ms / p50Total : 0 }
    }
  }

  return {
    run,
    items: items.length,
    completed,
    active,
    startedAt: startedAtMs === null ? null : new Date(startedAtMs).toISOString(),
    endedAt: endedAtMs === null ? null : new Date(endedAtMs).toISOString(),
    wallMs,
    throughputPerHour,
    waits: summarizeWaits(items),
    phases,
    bottleneck,
  }
}

// ── Rendering / CLI ────────────────────────────────────────────────────────

export function formatDuration(ms: number | null): string {
  if (ms === null) return "—"
  if (ms < 1000) return `${Math.round(ms)}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  const wholeSeconds = Math.round(seconds)
  const minutes = Math.floor(wholeSeconds / 60)
  if (minutes < 60) return `${minutes}m ${wholeSeconds % 60}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}

export function renderRunSummary(summary: RunSummary): string {
  const lines: string[] = []
  lines.push(`run ${summary.run || "(unknown)"}`)
  lines.push(`  items: ${summary.items} (${summary.completed} completed, ${summary.active} active)`)
  lines.push(`  wall time: ${formatDuration(summary.wallMs)}`)
  lines.push(
    `  throughput: ${summary.throughputPerHour === null ? "—" : `${summary.throughputPerHour.toFixed(2)} items/hour`}`,
  )
  lines.push(
    `  waits: heavy ${formatDuration(summary.waits.heavyMs)} (${summary.waits.samples} segment(s)), provider ${formatDuration(summary.waits.providerMs)}, env ${formatDuration(summary.waits.environmentMs)}`,
  )
  if (summary.startedAt) lines.push(`  started: ${summary.startedAt}`)
  if (summary.endedAt) lines.push(`  ended: ${summary.endedAt}`)
  lines.push("  phases (durations from completed phases only; gaps are explicit):")
  const header = ["phase", "n", "done", "skip", "notrun", "fail", "run", "p50", "p90", "total"]
  const rows = summary.phases.map((stats) => [
    stats.phase,
    String(stats.samples),
    String(stats.done),
    String(stats.skipped),
    String(stats.notRun),
    String(stats.failed),
    String(stats.running),
    formatDuration(stats.p50Ms),
    formatDuration(stats.p90Ms),
    formatDuration(stats.totalMs),
  ])
  const widths = header.map((cell, index) => Math.max(cell.length, ...rows.map((row) => row[index].length)))
  const render = (row: string[]) =>
    "    " +
    row
      .map((cell, index) => {
        const width = widths[index]
        return index === 0 ? cell.padEnd(width) : cell.padStart(width)
      })
      .join("  ")
  lines.push(render(header))
  for (const row of rows) lines.push(render(row))
  lines.push(
    summary.bottleneck
      ? `  bottleneck: ${summary.bottleneck.phase} — p50 ${formatDuration(summary.bottleneck.p50Ms)} (${(summary.bottleneck.share * 100).toFixed(0)}% of per-item phase p50)`
      : "  bottleneck: — (no completed phase durations recorded)",
  )
  return lines.join("\n")
}

/** The newest run in a store, by its recorded start; ties broken by id. */
export function latestRun(store: ItemMetricsStore): string | undefined {
  let best: { run: string; startedAt: number } | undefined
  for (const run of store.listRuns()) {
    let items: ItemMetrics[]
    try {
      items = store.loadRun(run)
    } catch {
      continue
    }
    if (items.length === 0) continue
    const summary = summarizeRun(items)
    const startedAt = summary.startedAt ? Date.parse(summary.startedAt) : 0
    if (!best || startedAt > best.startedAt || (startedAt === best.startedAt && run > best.run)) {
      best = { run, startedAt }
    }
  }
  return best?.run
}

export interface MetricsCliIO {
  out: (text: string) => void
  err: (text: string) => void
}

/**
 * `nocowboy roadmap metrics [--run <id>] [--json]`.
 *
 * Machine-readable output is `{ run, summary, items }` so the width benchmark
 * can consume it without parsing the human table.
 */
export function runMetricsCli(input: { root: string; run?: string; json?: boolean; io?: MetricsCliIO }): number {
  const io = input.io ?? { out: (text) => process.stdout.write(text), err: (text) => process.stderr.write(text) }
  const store = createFileItemMetricsStore(defaultMetricsDir(input.root))
  const run = input.run?.trim() || latestRun(store)
  if (!run) {
    io.err("no roadmap metrics recorded yet; run the harness or `nocowboy roadmap work` first\n")
    return 1
  }
  let items: ItemMetrics[]
  try {
    items = store.loadRun(run)
  } catch (error) {
    io.err(`${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
  if (items.length === 0) {
    io.err(`unknown roadmap run: ${run}\n`)
    return 1
  }
  const summary = summarizeRun(items)
  // Reviewer precision and escaped defects are part of the run report, not a
  // separate tool: a run that measures speed must show what it cost in review.
  const qualityLog = loadReviewQuality(input.root, run)
  const quality = summarizeReviewQuality({ run, events: qualityLog.events, invalid: qualityLog.invalid })
  if (input.json) io.out(`${JSON.stringify({ run, summary, review_quality: quality, items }, null, 2)}\n`)
  else io.out(`${renderRunSummary(summary)}\n  ${renderReviewQuality(quality)}\n`)
  return 0
}
