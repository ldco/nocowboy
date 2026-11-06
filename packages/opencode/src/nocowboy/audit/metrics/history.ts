/**
 * Persisted audit-metrics history.
 *
 * The history is append-only in practice: each completed audit run adds one
 * record, and a report reads the records back to compute current metrics, a
 * trend and a comparison baseline. Two stores ship here:
 *
 *   - an in-memory store for tests and one-shot reports;
 *   - a JSON file store for the CLI (`nocowboy audit report --metrics <file>`).
 *
 * Both validate at the trust boundary: a malformed record is rejected instead
 * of being counted, and a duplicate run id is refused so a retried run cannot
 * silently double-weight the metrics.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { buildMetricsReport } from "./report"
import {
  AUDIT_VERDICTS,
  type AuditRunRecord,
  type MetricsReport,
  type MetricsReportOptions,
} from "./types"

const HISTORY_VERSION = 1

/** Default persisted history, relative to the project root. */
export const DEFAULT_METRICS_HISTORY_PATH = join(".nocowboy", "audit", "metrics.json")

/** Absolute default history path under `.nocowboy/`. */
export function defaultMetricsHistoryPath(root: string = process.cwd()): string {
  return join(root, DEFAULT_METRICS_HISTORY_PATH)
}

export class MetricsHistoryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "MetricsHistoryError"
  }
}

const RECORD_FIELDS = new Set([
  "id",
  "at",
  "verdict",
  "findings",
  "falsePositives",
  "escapedDefects",
  "caughtDefects",
  "adversarialTotal",
  "adversarialConfirmed",
])

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
}

/** Validate one run record. Throws `MetricsHistoryError` on a contract breach. */
export function validateAuditRunRecord(value: unknown): AuditRunRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new MetricsHistoryError("audit run record must be an object")
  }
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!RECORD_FIELDS.has(key)) throw new MetricsHistoryError(`audit run record has an unknown field: ${key}`)
  }
  const id = typeof record.id === "string" ? record.id.trim() : ""
  if (!id) throw new MetricsHistoryError("audit run record requires a non-empty id")
  const at = typeof record.at === "string" ? record.at.trim() : ""
  if (!at || !Number.isFinite(Date.parse(at))) {
    throw new MetricsHistoryError(`audit run ${id} requires an ISO-8601 timestamp`)
  }
  if (!(AUDIT_VERDICTS as readonly string[]).includes(String(record.verdict))) {
    throw new MetricsHistoryError(`audit run ${id} has an invalid verdict: ${String(record.verdict)}`)
  }
  for (const field of [
    "findings",
    "falsePositives",
    "escapedDefects",
    "caughtDefects",
    "adversarialTotal",
    "adversarialConfirmed",
  ] as const) {
    if (!isCount(record[field])) {
      throw new MetricsHistoryError(`audit run ${id} requires a non-negative integer ${field}`)
    }
  }
  const findings = record.findings as number
  const falsePositives = record.falsePositives as number
  const adversarialTotal = record.adversarialTotal as number
  const adversarialConfirmed = record.adversarialConfirmed as number
  if (falsePositives > findings) {
    throw new MetricsHistoryError(`audit run ${id} cannot have more false positives than findings`)
  }
  if (adversarialConfirmed > adversarialTotal) {
    throw new MetricsHistoryError(`audit run ${id} cannot confirm more adversarial probes than it issued`)
  }
  return {
    id,
    at,
    verdict: record.verdict as AuditRunRecord["verdict"],
    findings,
    falsePositives,
    escapedDefects: record.escapedDefects as number,
    caughtDefects: record.caughtDefects as number,
    adversarialTotal,
    adversarialConfirmed,
  }
}

/** Parse a persisted history: `{ "version": 1, "runs": [...] }` or a bare array. */
export function parseMetricsHistory(json: string): AuditRunRecord[] {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch (error) {
    throw new MetricsHistoryError(
      `invalid metrics history JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const runs = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as { runs?: unknown }).runs)
      ? (data as { runs: unknown[] }).runs
      : undefined
  if (!runs) {
    throw new MetricsHistoryError('expected a JSON array or an object with a "runs" array')
  }
  if (!Array.isArray(data) && data && typeof data === "object" && "version" in data) {
    if ((data as { version?: unknown }).version !== HISTORY_VERSION) {
      throw new MetricsHistoryError(`unsupported metrics history version: ${String((data as { version?: unknown }).version)}`)
    }
  }
  const seen = new Set<string>()
  return runs.map((item, index) => {
    let record: AuditRunRecord
    try {
      record = validateAuditRunRecord(item)
    } catch (error) {
      throw new MetricsHistoryError(`invalid audit run at index ${index}: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (seen.has(record.id)) throw new MetricsHistoryError(`duplicate audit run id: ${record.id}`)
    seen.add(record.id)
    return record
  })
}

export function serializeMetricsHistory(runs: readonly AuditRunRecord[]): string {
  return `${JSON.stringify({ version: HISTORY_VERSION, runs }, null, 2)}\n`
}

export interface MetricsHistoryStore {
  load(): AuditRunRecord[]
  save(runs: readonly AuditRunRecord[]): void
}

function cloneRun(run: AuditRunRecord): AuditRunRecord {
  return { ...run }
}

/** In-memory store; `seed` lets a test start from a known history. */
export function createMemoryHistoryStore(seed: readonly AuditRunRecord[] = []): MetricsHistoryStore {
  let runs = seed.map(cloneRun)
  return {
    load: () => runs.map(cloneRun),
    save: (next) => {
      runs = next.map(cloneRun)
    },
  }
}

/** JSON file store. A missing file is an empty history; writes create parents. */
export function createFileHistoryStore(path: string): MetricsHistoryStore {
  return {
    load: () => {
      if (!existsSync(path)) return []
      return parseMetricsHistory(readFileSync(path, "utf-8"))
    },
    save: (runs) => {
      const parent = dirname(path)
      if (parent && !existsSync(parent)) mkdirSync(parent, { recursive: true })
      // Write-then-rename: a crash mid-write cannot truncate the persisted
      // history and silently corrupt the trend.
      const temporary = `${path}.tmp-${process.pid}`
      writeFileSync(temporary, serializeMetricsHistory(runs), "utf-8")
      renameSync(temporary, path)
    },
  }
}

/**
 * Facade over a store: append a run, read the history, build the report.
 *
 * Recording is validated and non-idempotent by design: a duplicate id is an
 * error, because silently ignoring or overwriting it would corrupt the trend.
 */
export class AuditMetricsHistory {
  constructor(private readonly store: MetricsHistoryStore) {}

  runs(): AuditRunRecord[] {
    return this.store.load()
  }

  record(run: AuditRunRecord): AuditRunRecord {
    const record = validateAuditRunRecord(run)
    const runs = this.store.load()
    if (runs.some((existing) => existing.id === record.id)) {
      throw new MetricsHistoryError(`duplicate audit run id: ${record.id}`)
    }
    this.store.save([...runs, record])
    return cloneRun(record)
  }

  report(options: MetricsReportOptions = {}): MetricsReport {
    return buildMetricsReport(this.store.load(), options)
  }
}

/** History persisted under `<root>/.nocowboy/audit/metrics.json` by default. */
export function createDefaultMetricsHistory(root: string = process.cwd()): AuditMetricsHistory {
  return new AuditMetricsHistory(createFileHistoryStore(defaultMetricsHistoryPath(root)))
}
