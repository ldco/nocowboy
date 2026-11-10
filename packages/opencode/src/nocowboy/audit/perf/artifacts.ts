/**
 * Performance artifact discovery and parsing.
 *
 * A performance number is only trusted when a real artifact in the repository
 * carries it. This module is the trust boundary: it finds artifacts, validates
 * their shape and turns them into `PerfMeasurement`s, or records a failure that
 * leaves the metric unchecked.
 *
 * Supported shapes:
 *
 *   nocowboy.perf.report   the harness's own normalized report (`kind` field);
 *   lighthouse             a Lighthouse JSON report, mapped to Core Web Vitals;
 *   k6                     a k6 `--summary-export` JSON, percentiles + rates;
 *   autocannon             an autocannon `-j` result (p50/p99 and throughput —
 *                          p95 is absent from autocannon and stays unmeasured);
 *   nocowboy.perf.db       slow queries and per-table pressure from a database
 *                          statistics exporter;
 *   nocowboy.perf.budgets  declared ceilings;
 *   nocowboy.perf.baseline the accepted values of the previous run.
 *
 * Discovery is bounded: a JSON file is considered only when it lives under a
 * conventional artifact directory (`perf/`, `bench/`, `benchmarks/`, `reports/`,
 * `performance/`, `lighthouse/`), carries a perf-ish name (`lighthouse-*.json`,
 * `k6-summary.json`, `budgets.json`, …), or sits at a documented default path
 * (`PERF_DEFAULT_PATHS`). Shape then confirms the kind. The bound matters: an
 * audit that sniffed every JSON in the tree would also read its own report
 * sidecars and change its result on the second run.
 *
 * A malformed file at a documented default path is a reported failure instead
 * of being skipped — a typo in `perf/report.json` must not look like "nothing
 * was measured".
 *
 * No number is inferred, averaged or defaulted. `null` Lighthouse audits and
 * metrics a tool does not publish are simply not measured.
 *
 * Pure: reads no filesystem, only the file texts handed in.
 */

import { extensionOf, normalizePath, type SourceFile } from "../contract/domain/source"
import {
  PERF_ARTIFACT_VERSION,
  PERF_BASELINE_KIND,
  PERF_BUDGETS_KIND,
  PERF_DB_KIND,
  PERF_DEFAULT_PATHS,
  PERF_REPORT_KIND,
  perfMetric,
  type PerfArtifactFailure,
  type PerfArtifactKind,
  type PerfArtifactSummary,
  type PerfBaselineArtifact,
  type PerfBudgetDeclaration,
  type PerfDatabaseArtifact,
  type PerfMeasurement,
  type PerfSlowQuery,
  type PerfTablePressure,
  type PerfUnit,
} from "./types"

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as JsonRecord
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function nonNegative(value: unknown): number | undefined {
  const number = finiteNumber(value)
  return number !== undefined && number >= 0 ? number : undefined
}

function requireNumber(value: unknown, label: string): number {
  const number = nonNegative(value)
  if (number === undefined) throw new Error(`${label} must be a non-negative finite number`)
  return number
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} must be a non-empty string`)
  return value.trim()
}

function requireArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`)
  return value
}

function requireVersion(record: JsonRecord, path: string): void {
  if (record.version !== PERF_ARTIFACT_VERSION) {
    throw new Error(
      `${path} must declare version ${PERF_ARTIFACT_VERSION}, got ${String(record.version)}`,
    )
  }
}

/** A metric value must be inside the range its unit allows; a ratio cannot be 12. */
function validateRange(metric: string, unit: PerfUnit, value: number, path: string): void {
  if (value < 0) throw new Error(`metric "${metric}" in ${path} cannot be negative`)
  if (unit === "ratio" && value > 1) {
    throw new Error(`metric "${metric}" in ${path} is a ratio and must be between 0 and 1, got ${value}`)
  }
  if (unit === "percent" && value > 100) {
    throw new Error(`metric "${metric}" in ${path} is a percentage and must be between 0 and 100, got ${value}`)
  }
}

function metricSample(metric: string, value: unknown, path: string): { metric: string; value: number } {
  const definition = perfMetric(metric)
  if (!definition) throw new Error(`unknown performance metric "${metric}" in ${path}`)
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`metric "${metric}" in ${path} must be a finite number`)
  }
  validateRange(metric, definition.unit, value, path)
  return { metric, value }
}

interface ParsedPerfReport {
  tool: string
  metrics: Array<{ metric: string; value: number }>
}

/** Parse a `nocowboy.perf.report` artifact. Throws on any breach. */
export function parsePerfReportValue(value: unknown, path: string): ParsedPerfReport {
  const record = asRecord(value)
  if (!record) throw new Error(`${path} must be a JSON object`)
  if (record.kind !== PERF_REPORT_KIND) throw new Error(`${path} is not a ${PERF_REPORT_KIND} artifact`)
  requireVersion(record, path)
  const metricsRecord = asRecord(record.metrics)
  if (!metricsRecord) throw new Error(`${path} requires a "metrics" object`)
  const metrics = Object.entries(metricsRecord).map(([metric, raw]) => metricSample(metric, raw, path))
  if (metrics.length === 0) throw new Error(`${path} declares no metric`)
  const tool = typeof record.tool === "string" && record.tool.trim() !== "" ? record.tool.trim() : "report"
  return { tool, metrics }
}

/** Parse a `nocowboy.perf.budgets` artifact. */
export function parsePerfBudgetsValue(value: unknown, path: string): PerfBudgetDeclaration[] {
  const record = asRecord(value)
  if (!record) throw new Error(`${path} must be a JSON object`)
  if (record.kind !== PERF_BUDGETS_KIND) throw new Error(`${path} is not a ${PERF_BUDGETS_KIND} artifact`)
  requireVersion(record, path)
  const entries = requireArray(record.budgets, `${path}: "budgets"`)
  if (entries.length === 0) throw new Error(`${path} declares no budget`)
  const budgets: PerfBudgetDeclaration[] = []
  for (const [index, entry] of entries.entries()) {
    const budget = asRecord(entry)
    if (!budget) throw new Error(`${path}: budget ${index} must be an object`)
    const metric = requireString(budget.metric, `${path}: budget ${index} metric`)
    const definition = perfMetric(metric)
    if (!definition) throw new Error(`${path}: budget ${index} names unknown metric "${metric}"`)
    // A declared budget is a ceiling (`max`). A higher-is-better metric has no
    // ceiling: a ceiling on throughput or a cache hit rate would report an
    // improvement as a breach. The declaration is refused by name instead of
    // being read backwards; the metric then stays `unbudgeted`.
    if (definition.direction === "higher") {
      throw new Error(
        `${path}: budget ${index} (${metric}) declares a max, but ${metric} is higher-is-better; a ceiling would flag an improvement as a breach`,
      )
    }
    const max = requireNumber(budget.max, `${path}: budget ${index} (${metric}) max`)
    const tolerance =
      budget.maxRegressionPercent === undefined
        ? undefined
        : requireNumber(budget.maxRegressionPercent, `${path}: budget ${index} (${metric}) maxRegressionPercent`)
    budgets.push(tolerance === undefined ? { metric, max } : { metric, max, maxRegressionPercent: tolerance })
  }
  return budgets
}

/** Parse a `nocowboy.perf.baseline` artifact into metric -> accepted value. */
export function parsePerfBaselineValue(value: unknown, path: string): Record<string, number> {
  const record = asRecord(value)
  if (!record) throw new Error(`${path} must be a JSON object`)
  if (record.kind !== PERF_BASELINE_KIND) throw new Error(`${path} is not a ${PERF_BASELINE_KIND} artifact`)
  requireVersion(record, path)
  const metricsRecord = asRecord(record.metrics)
  if (!metricsRecord) throw new Error(`${path} requires a "metrics" object`)
  const metrics: Record<string, number> = {}
  for (const [metric, raw] of Object.entries(metricsRecord)) {
    metrics[metric] = metricSample(metric, raw, path).value
  }
  if (Object.keys(metrics).length === 0) throw new Error(`${path} records no metric`)
  return metrics
}

/** Parse a `nocowboy.perf.db` statistics artifact. */
export function parsePerfDatabaseValue(value: unknown, path: string): PerfDatabaseArtifact {
  const record = asRecord(value)
  if (!record) throw new Error(`${path} must be a JSON object`)
  if (record.kind !== PERF_DB_KIND) throw new Error(`${path} is not a ${PERF_DB_KIND} artifact`)
  requireVersion(record, path)
  if (record.slowQueries === undefined && record.tables === undefined) {
    throw new Error(`${path} requires "slowQueries" or "tables"`)
  }
  const slowQueries: PerfSlowQuery[] | undefined =
    record.slowQueries === undefined
      ? undefined
      : requireArray(record.slowQueries, `${path}: "slowQueries"`).map((entry, index) => {
          const row = asRecord(entry)
          if (!row) throw new Error(`${path}: slowQueries[${index}] must be an object`)
          const query = requireString(row.query, `${path}: slowQueries[${index}] query`)
          const meanTimeMs = requireNumber(row.meanTimeMs, `${path}: slowQueries[${index}] meanTimeMs`)
          const calls = row.calls === undefined ? undefined : requireNumber(row.calls, `${path}: slowQueries[${index}] calls`)
          const rows = row.rows === undefined ? undefined : requireNumber(row.rows, `${path}: slowQueries[${index}] rows`)
          return {
            query,
            meanTimeMs,
            ...(calls === undefined ? {} : { calls }),
            ...(rows === undefined ? {} : { rows }),
          }
        })
  const tables: PerfTablePressure[] | undefined =
    record.tables === undefined
      ? undefined
      : requireArray(record.tables, `${path}: "tables"`).map((entry, index) => {
          const row = asRecord(entry)
          if (!row) throw new Error(`${path}: tables[${index}] must be an object`)
          const name = requireString(row.name, `${path}: tables[${index}] name`)
          const seqScans =
            row.seqScans === undefined ? undefined : requireNumber(row.seqScans, `${path}: tables[${index}] seqScans`)
          const sizeMb = row.sizeMb === undefined ? undefined : requireNumber(row.sizeMb, `${path}: tables[${index}] sizeMb`)
          const locks = row.locks === undefined ? undefined : requireNumber(row.locks, `${path}: tables[${index}] locks`)
          return {
            name,
            ...(seqScans === undefined ? {} : { seqScans }),
            ...(sizeMb === undefined ? {} : { sizeMb }),
            ...(locks === undefined ? {} : { locks }),
          }
        })
  const database = typeof record.database === "string" && record.database.trim() !== "" ? record.database.trim() : undefined
  const slowQueryThresholdMs =
    record.slowQueryThresholdMs === undefined
      ? undefined
      : requireNumber(record.slowQueryThresholdMs, `${path}: slowQueryThresholdMs`)
  return {
    path,
    ...(database === undefined ? {} : { database }),
    ...(slowQueryThresholdMs === undefined ? {} : { slowQueryThresholdMs }),
    ...(slowQueries === undefined ? {} : { slowQueries }),
    ...(tables === undefined ? {} : { tables }),
  }
}

/** Metrics a database statistics artifact supplies; absent sections stay unmeasured. */
export function databaseMetrics(artifact: PerfDatabaseArtifact): Array<{ metric: string; value: number }> {
  const metrics: Array<{ metric: string; value: number }> = []
  if (artifact.slowQueries) metrics.push({ metric: "db.slowQueries", value: artifact.slowQueries.length })
  if (artifact.tables) {
    const seqScans = artifact.tables.flatMap((table) => (table.seqScans === undefined ? [] : [table.seqScans]))
    if (seqScans.length > 0) {
      metrics.push({ metric: "db.seqScans", value: seqScans.reduce((sum, value) => sum + value, 0) })
    }
    const locks = artifact.tables.flatMap((table) => (table.locks === undefined ? [] : [table.locks]))
    if (locks.length > 0) {
      metrics.push({ metric: "db.locks", value: locks.reduce((sum, value) => sum + value, 0) })
    }
    const sizes = artifact.tables.flatMap((table) => (table.sizeMb === undefined ? [] : [table.sizeMb]))
    if (sizes.length > 0) metrics.push({ metric: "db.largestTableMb", value: Math.max(...sizes) })
  }
  return metrics
}

/** Lighthouse audit key -> catalog metric, in priority order. */
const LIGHTHOUSE_AUDITS: ReadonlyArray<readonly [string, string]> = [
  ["largest-contentful-paint", "web.lcp"],
  ["interaction-to-next-paint", "web.inp"],
  ["experimental-interaction-to-next-paint", "web.inp"],
  ["cumulative-layout-shift", "web.cls"],
  ["total-blocking-time", "web.tbt"],
  ["server-response-time", "web.ttfb"],
]

function lighthouseMetrics(report: JsonRecord): Array<{ metric: string; value: number }> {
  const audits = asRecord(report.audits)
  if (!audits) return []
  const metricIds = new Set<string>()
  const metrics: Array<{ metric: string; value: number }> = []
  for (const [auditKey, metric] of LIGHTHOUSE_AUDITS) {
    if (metricIds.has(metric)) continue
    const audit = asRecord(audits[auditKey])
    if (!audit) continue
    const value = nonNegative(audit.numericValue)
    if (value === undefined) continue
    const definition = perfMetric(metric)
    if (!definition) continue
    // A null audit means "not applicable to this run"; it is not a measurement.
    validateRange(metric, definition.unit, value, "lighthouse")
    metricIds.add(metric)
    metrics.push({ metric, value })
  }
  return metrics
}

function k6Value(duration: JsonRecord, key: string): number | undefined {
  const values = asRecord(duration.values)
  const nested = values ? nonNegative(values[key]) : undefined
  return nested ?? nonNegative(duration[key])
}

function k6Metrics(report: JsonRecord): Array<{ metric: string; value: number }> {
  const metrics = asRecord(report.metrics)
  if (!metrics) return []
  const out: Array<{ metric: string; value: number }> = []
  const duration = asRecord(metrics.http_req_duration)
  if (duration) {
    for (const [key, metric] of [
      ["p(50)", "api.latency.p50"],
      ["p(95)", "api.latency.p95"],
      ["p(99)", "api.latency.p99"],
    ] as const) {
      const value = k6Value(duration, key)
      if (value !== undefined) out.push({ metric, value })
    }
  }
  const requests = asRecord(metrics.http_reqs)
  if (requests) {
    const rate = k6Value(requests, "rate")
    if (rate !== undefined) out.push({ metric: "api.throughput", value: rate })
  }
  const failed = asRecord(metrics.http_req_failed)
  if (failed) {
    const rate = k6Value(failed, "rate")
    if (rate !== undefined && rate <= 1) out.push({ metric: "api.errorRate", value: rate })
  }
  return out
}

interface AutocannonEntry {
  latency?: { p50?: unknown; p99?: unknown }
  requests?: { average?: unknown; total?: unknown }
  errors?: unknown
  non2xx?: unknown
}

function isAutocannonEntry(value: unknown): value is AutocannonEntry {
  const record = asRecord(value)
  if (!record) return false
  if (asRecord(record.latency) === undefined) return false
  if (asRecord(record.requests) === undefined) return false
  // `connections` and `duration` are always part of an autocannon summary and
  // keep an unrelated object with `latency`/`requests` from being misread.
  return finiteNumber(record.connections) !== undefined && finiteNumber(record.duration) !== undefined
}

function autocannonMetrics(entry: AutocannonEntry): Array<{ metric: string; value: number }> {
  const out: Array<{ metric: string; value: number }> = []
  const latency = entry.latency ?? {}
  // autocannon publishes p50 and p99, not p95: p95 stays unmeasured by design.
  const p50 = nonNegative(latency.p50)
  if (p50 !== undefined) out.push({ metric: "api.latency.p50", value: p50 })
  const p99 = nonNegative(latency.p99)
  if (p99 !== undefined) out.push({ metric: "api.latency.p99", value: p99 })
  const requests = entry.requests ?? {}
  const throughput = nonNegative(requests.average)
  if (throughput !== undefined) out.push({ metric: "api.throughput", value: throughput })
  const errors = nonNegative(entry.errors)
  const non2xx = nonNegative(entry.non2xx)
  const total = nonNegative(requests.total)
  if (errors !== undefined && non2xx !== undefined && total !== undefined && total > 0) {
    const rate = (errors + non2xx) / total
    if (rate <= 1) out.push({ metric: "api.errorRate", value: rate })
  }
  return out
}

type SniffedKind = PerfArtifactKind | undefined

function sniff(value: unknown): SniffedKind {
  const record = asRecord(value)
  if (!record) {
    if (Array.isArray(value) && value.length > 0 && value.every((entry) => isAutocannonEntry(entry))) return "autocannon"
    return undefined
  }
  switch (record.kind) {
    case PERF_REPORT_KIND:
      return "report"
    case PERF_BUDGETS_KIND:
      return "budgets"
    case PERF_BASELINE_KIND:
      return "baseline"
    case PERF_DB_KIND:
      return "db"
    default:
      break
  }
  if (typeof record.lighthouseVersion === "string" && asRecord(record.audits)) return "lighthouse"
  const metrics = asRecord(record.metrics)
  if (metrics && asRecord(metrics.http_req_duration)) return "k6"
  if (isAutocannonEntry(record)) return "autocannon"
  return undefined
}

function defaultRole(path: string): PerfArtifactKind | undefined {
  const normalized = normalizePath(path)
  for (const role of ["report", "budgets", "baseline", "db"] as const) {
    if (normalized === PERF_DEFAULT_PATHS[role]) return role
  }
  return undefined
}

/** Directories a project conventionally keeps performance artifacts in. */
const ARTIFACT_DIR_SEGMENTS: ReadonlySet<string> = new Set([
  "perf",
  "perf-report",
  "perf-reports",
  "bench",
  "benchmark",
  "benchmarks",
  "reports",
  "performance",
  "lighthouse",
])

/** A perf-ish basename, e.g. `lighthouse-home.json`, `k6-summary.json`, `budgets.json`. */
const ARTIFACT_NAME_HINT = /(?:lighthouse|k6|autocannon|performance|perf-report|bench|benchmark|budget|baseline)/i

/**
 * Whether a file may carry a performance artifact.
 *
 * JSON is only parsed for candidates. The bound is what keeps the domain
 * deterministic: the audit's own JSON sidecars (written under `docs/audit` or a
 * caller-chosen `out/`) are not candidates, so writing a report cannot change
 * the next report.
 */
export function isPerfArtifactCandidate(path: string): boolean {
  const normalized = normalizePath(path).toLowerCase()
  if (defaultRole(normalized)) return true
  const segments = normalized.split("/")
  const base = segments[segments.length - 1] ?? ""
  if (segments.slice(0, -1).some((segment) => ARTIFACT_DIR_SEGMENTS.has(segment))) return true
  return ARTIFACT_NAME_HINT.test(base.replace(/\.json$/, ""))
}

export interface PerfArtifactRead {
  /** Accepted measurements, sorted by metric id. */
  measurements: PerfMeasurement[]
  /** Declared budgets with the artifact that declared them. */
  declaredBudgets: Array<{ path: string; budgets: PerfBudgetDeclaration[] }>
  /** Accepted baseline, when exactly one baseline artifact is present. */
  baseline?: { path: string; metrics: Record<string, number> }
  databases: PerfDatabaseArtifact[]
  artifacts: PerfArtifactSummary[]
  failures: PerfArtifactFailure[]
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Read every performance artifact among `files`.
 *
 * A malformed artifact never throws: it becomes a failure so its metrics stay
 * unchecked, and the rest of the domain keeps working.
 */
export function readPerfArtifacts(files: readonly SourceFile[]): PerfArtifactRead {
  const measurements: PerfMeasurement[] = []
  const declaredBudgets: PerfArtifactRead["declaredBudgets"] = []
  const databases: PerfDatabaseArtifact[] = []
  const artifacts: PerfArtifactSummary[] = []
  const failures: PerfArtifactFailure[] = []
  const baselines: Array<{ path: string; metrics: Record<string, number> }> = []

  const accept = (
    path: string,
    kind: PerfArtifactKind,
    tool: string,
    metrics: Array<{ metric: string; value: number }>,
  ): void => {
    for (const sample of metrics) measurements.push({ ...sample, path, tool })
    artifacts.push({ path, kind, tool, metrics: metrics.length })
  }

  for (const file of files) {
    if (extensionOf(file.path) !== "json") continue
    const path = normalizePath(file.path)
    if (!isPerfArtifactCandidate(path)) continue
    const expected = defaultRole(path)
    let parsed: unknown
    try {
      parsed = JSON.parse(file.source)
    } catch (error) {
      if (expected) failures.push({ path, reason: `invalid JSON: ${errorText(error)}` })
      continue
    }
    const kind = expected ?? sniff(parsed)
    if (!kind) continue
    try {
      switch (kind) {
        case "report": {
          const report = parsePerfReportValue(parsed, path)
          accept(path, "report", report.tool, report.metrics)
          break
        }
        case "budgets": {
          declaredBudgets.push({ path, budgets: parsePerfBudgetsValue(parsed, path) })
          artifacts.push({ path, kind, tool: "budgets", metrics: 0 })
          break
        }
        case "baseline": {
          baselines.push({ path, metrics: parsePerfBaselineValue(parsed, path) })
          artifacts.push({ path, kind, tool: "baseline", metrics: 0 })
          break
        }
        case "db": {
          const database = parsePerfDatabaseValue(parsed, path)
          databases.push(database)
          accept(path, "db", database.database ?? "db", databaseMetrics(database))
          break
        }
        case "lighthouse": {
          accept(path, "lighthouse", "lighthouse", lighthouseMetrics(asRecord(parsed) ?? {}))
          break
        }
        case "k6": {
          accept(path, "k6", "k6", k6Metrics(asRecord(parsed) ?? {}))
          break
        }
        case "autocannon": {
          const entries = Array.isArray(parsed) ? parsed : [parsed]
          if (entries.length !== 1) {
            throw new Error(
              `${path} holds ${entries.length} autocannon results; export one route per artifact so latency is not ambiguous`,
            )
          }
          accept(path, "autocannon", "autocannon", autocannonMetrics(entries[0] as AutocannonEntry))
          break
        }
      }
    } catch (error) {
      failures.push({ path, reason: errorText(error) })
    }
  }

  // One metric, one artifact. Averaging two artifacts would invent a number, and
  // picking one would hide the other, so an ambiguous metric is left unmeasured.
  const byMetric = new Map<string, PerfMeasurement[]>()
  for (const measurement of measurements) {
    const list = byMetric.get(measurement.metric)
    if (list) list.push(measurement)
    else byMetric.set(measurement.metric, [measurement])
  }
  const accepted: PerfMeasurement[] = []
  for (const [metric, list] of byMetric) {
    const [only] = list
    if (only && list.length === 1) {
      accepted.push(only)
      continue
    }
    const paths = [...new Set(list.map((entry) => entry.path))].sort()
    failures.push({
      path: paths.join(", "),
      reason: `metric "${metric}" is measured by more than one artifact (${paths.join(", ")}); the ambiguous value was not used`,
    })
  }

  // One budget per metric, first declaration wins. The set is updated as each
  // entry is accepted, so a duplicate *inside one artifact* is caught too — not
  // only a duplicate between two artifacts. Every duplicate is named; the later
  // value is never used.
  const seenBudgets = new Set<string>()
  const uniqueBudgets: PerfArtifactRead["declaredBudgets"] = []
  for (const declaration of declaredBudgets) {
    const fresh: PerfBudgetDeclaration[] = []
    for (const budget of declaration.budgets) {
      if (seenBudgets.has(budget.metric)) {
        failures.push({
          path: declaration.path,
          reason: `budget for "${budget.metric}" is declared more than once; the later declaration was not used`,
        })
        continue
      }
      seenBudgets.add(budget.metric)
      fresh.push(budget)
    }
    if (fresh.length > 0) uniqueBudgets.push({ path: declaration.path, budgets: fresh })
  }

  let baseline: PerfArtifactRead["baseline"]
  if (baselines.length === 1) baseline = baselines[0]
  else if (baselines.length > 1) {
    const paths = baselines.map((entry) => entry.path).sort()
    failures.push({
      path: paths.join(", "),
      reason: `more than one baseline artifact (${paths.join(", ")}); the trend was not computed`,
    })
  }

  accepted.sort((left, right) => left.metric.localeCompare(right.metric))
  artifacts.sort((left, right) => left.path.localeCompare(right.path))
  failures.sort((left, right) => left.path.localeCompare(right.path))
  return { measurements: accepted, declaredBudgets: uniqueBudgets, ...(baseline ? { baseline } : {}), databases, artifacts, failures }
}
