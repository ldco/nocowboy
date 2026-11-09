/**
 * Performance audit domain: metric catalog and result contracts.
 *
 * Performance is the only audit domain whose verdict depends on a measurement
 * rather than a source declaration. The contract is therefore stricter than
 * elsewhere:
 *
 *   - every number comes from a real artifact in the repository (a benchmark
 *     report, a Lighthouse JSON, a k6 summary, a database statistics dump);
 *   - a metric the audit did not measure is `unchecked` with the reason and the
 *     artifact it needs — never `clean`;
 *   - a budget breach is stated as an absolute delta and a percentage of the
 *     budget, and a regression as an absolute delta and a percentage of the
 *     baseline.
 *
 * The catalog is the single source of truth for a metric's unit, its direction
 * (lower or higher is better) and its default regression tolerance. Only
 * thresholds published by an external standard (Core Web Vitals "good"
 * boundaries, TBT 200 ms) are defaults; everything else must be declared in a
 * `nocowboy.perf.budgets` artifact, so the audit cannot invent a target.
 *
 * Pure: no filesystem, no engine.
 */

import type { AuditFinding } from "../finding"
import type { DomainResult } from "../contract/domain/types"

/** Language key for measurement-derived rules: they are language-independent. */
export const PERF_LANGUAGE = "any"
export const PERF_RULE_VERSION = "1.0.0"

/** Rule ids of the performance domain, keyed so no two detectors can overwrite one another. */
export const PERF_RULE_IDS = {
  /** A measured metric is above its budget. Confirmed: the artifact is the proof. */
  budgetExceeded: "perf/budget-exceeded",
  /** A measured metric moved against its direction beyond the tolerance of the baseline. */
  regression: "perf/regression",
  /** A database statistics artifact reports a slow query. */
  slowQuery: "perf/slow-query",
  /** A database statistics artifact reports a table whose sequential scans crossed its threshold. */
  sequentialScan: "perf/sequential-scan",
  /** A database statistics artifact reports a table whose lock waits crossed its threshold. */
  tableLock: "perf/table-lock",
  /** An `<img>` without intrinsic dimensions: layout shift risk. */
  imgWithoutDimensions: "perf/img-without-dimensions",
  /** A `@font-face` without `font-display`: invisible-text and layout-shift risk. */
  fontDisplayMissing: "perf/font-display-missing",
  /** A render-blocking classic script in `<head>`. */
  renderBlockingScript: "perf/render-blocking-script",
} as const

export type PerfUnit = "ms" | "kb" | "mb" | "count" | "ratio" | "per-second" | "percent"

export type PerfDirection = "lower" | "higher"

/** The audit families a metric belongs to; the coverage table is grouped by them. */
const PERF_FAMILIES = ["frontend", "api", "db", "memory", "startup", "resources"] as const
type PerfFamily = (typeof PERF_FAMILIES)[number]

interface PerfMetricDefinition {
  /** Dot-separated stable id, e.g. `web.lcp` or `api.latency.p95`. */
  id: string
  family: PerfFamily
  title: string
  unit: PerfUnit
  /** Which way is an improvement: latency is lower-better, throughput higher-better. */
  direction: PerfDirection
  /**
   * Ceiling published by an external standard. Only thresholds with a citable
   * standard are defaults; a project's own target is declared in its budget
   * artifact. Absent means "a budget must be declared to flag this metric".
   */
  defaultMax?: number
  /** Default allowed movement against the baseline, in percent. */
  regressionTolerancePercent: number
}

const METRIC_LIST: readonly PerfMetricDefinition[] = [
  // ── frontend ────────────────────────────────────────────────────────────
  {
    id: "web.lcp",
    family: "frontend",
    title: "Largest Contentful Paint",
    unit: "ms",
    direction: "lower",
    defaultMax: 2500,
    regressionTolerancePercent: 10,
  },
  {
    id: "web.inp",
    family: "frontend",
    title: "Interaction to Next Paint",
    unit: "ms",
    direction: "lower",
    defaultMax: 200,
    regressionTolerancePercent: 10,
  },
  {
    id: "web.cls",
    family: "frontend",
    title: "Cumulative Layout Shift",
    unit: "ratio",
    direction: "lower",
    defaultMax: 0.1,
    regressionTolerancePercent: 10,
  },
  {
    id: "web.tbt",
    family: "frontend",
    title: "Total Blocking Time",
    unit: "ms",
    direction: "lower",
    defaultMax: 200,
    regressionTolerancePercent: 10,
  },
  {
    id: "web.ttfb",
    family: "frontend",
    title: "Time to First Byte",
    unit: "ms",
    direction: "lower",
    defaultMax: 800,
    regressionTolerancePercent: 10,
  },
  {
    id: "web.bundle.initialKb",
    family: "frontend",
    title: "Initial bundle size",
    unit: "kb",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  {
    id: "web.bundle.largestChunkKb",
    family: "frontend",
    title: "Largest chunk",
    unit: "kb",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  {
    id: "web.hydrationMs",
    family: "frontend",
    title: "Hydration time",
    unit: "ms",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  // ── api ─────────────────────────────────────────────────────────────────
  {
    id: "api.latency.p50",
    family: "api",
    title: "API latency p50",
    unit: "ms",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  {
    id: "api.latency.p95",
    family: "api",
    title: "API latency p95",
    unit: "ms",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  {
    id: "api.latency.p99",
    family: "api",
    title: "API latency p99",
    unit: "ms",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  {
    id: "api.throughput",
    family: "api",
    title: "API throughput",
    unit: "per-second",
    direction: "higher",
    regressionTolerancePercent: 10,
  },
  {
    id: "api.errorRate",
    family: "api",
    title: "API error rate",
    unit: "ratio",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  {
    id: "api.queryCount",
    family: "api",
    title: "Queries per request",
    unit: "count",
    direction: "lower",
    regressionTolerancePercent: 0,
  },
  // ── db ──────────────────────────────────────────────────────────────────
  {
    id: "db.slowQueries",
    family: "db",
    title: "Slow queries",
    unit: "count",
    direction: "lower",
    regressionTolerancePercent: 0,
  },
  {
    id: "db.seqScans",
    family: "db",
    title: "Sequential scans",
    unit: "count",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  {
    id: "db.locks",
    family: "db",
    title: "Lock waits",
    unit: "count",
    direction: "lower",
    regressionTolerancePercent: 0,
  },
  {
    id: "db.largestTableMb",
    family: "db",
    title: "Largest table",
    unit: "mb",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  {
    id: "db.poolUtilization",
    family: "db",
    title: "Connection-pool utilisation",
    unit: "ratio",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  // ── memory ──────────────────────────────────────────────────────────────
  {
    id: "mem.heapPeakMb",
    family: "memory",
    title: "Peak heap",
    unit: "mb",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  {
    id: "mem.growthMbPerHour",
    family: "memory",
    title: "Heap growth per hour",
    unit: "mb",
    direction: "lower",
    regressionTolerancePercent: 0,
  },
  // ── startup ─────────────────────────────────────────────────────────────
  {
    id: "start.coldMs",
    family: "startup",
    title: "Cold start",
    unit: "ms",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  {
    id: "start.warmMs",
    family: "startup",
    title: "Warm start",
    unit: "ms",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  {
    id: "queue.depth",
    family: "startup",
    title: "Background job queue depth",
    unit: "count",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  // ── resources ───────────────────────────────────────────────────────────
  {
    id: "cpu.percent",
    family: "resources",
    title: "CPU utilisation",
    unit: "percent",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  {
    id: "io.waitMs",
    family: "resources",
    title: "I/O wait",
    unit: "ms",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  {
    id: "net.egressKb",
    family: "resources",
    title: "Egress per request",
    unit: "kb",
    direction: "lower",
    regressionTolerancePercent: 10,
  },
  {
    id: "cache.hitRate",
    family: "resources",
    title: "Cache hit rate",
    unit: "ratio",
    direction: "higher",
    regressionTolerancePercent: 10,
  },
]

/** The catalog, keyed by metric id. */
export const PERF_METRICS: ReadonlyMap<string, PerfMetricDefinition> = new Map(
  METRIC_LIST.map((definition) => [definition.id, definition]),
)

/** The catalog in declaration order (stable report output). */
export const PERF_METRIC_LIST: readonly PerfMetricDefinition[] = METRIC_LIST

export function perfMetric(id: string): PerfMetricDefinition | undefined {
  return PERF_METRICS.get(id)
}

/** A measured metric and the artifact that supplied it. */
export interface PerfMeasurement {
  metric: string
  value: number
  /** Repository-relative path of the artifact the number came from. */
  path: string
  /** Adapter that produced the number: `report`, `lighthouse`, `k6`, `autocannon`, `db`. */
  tool: string
}

/** One declared budget; `maxRegressionPercent` falls back to the catalog tolerance. */
export interface PerfBudgetDeclaration {
  metric: string
  max: number
  maxRegressionPercent?: number
}

/** A budget after merging declarations over the catalog defaults. */
export interface ResolvedPerfBudget {
  metric: string
  max: number
  maxRegressionPercent: number
  /** Where the budget came from: an artifact path or the catalog threshold. */
  source: string
  declared: boolean
}

/** Budget verdict for one measured metric. */
export interface PerfBudgetOutcome {
  metric: string
  value: number
  unit: PerfUnit
  max: number
  /** `value - max`; negative means under budget. */
  delta: number
  /** `delta / max * 100`, rounded to one decimal; null when `max` is 0. */
  percent: number | null
  status: "pass" | "exceeded"
  source: string
}

/** Baseline comparison for one measured metric. */
export interface PerfTrendOutcome {
  metric: string
  unit: PerfUnit
  current: number
  baseline: number
  delta: number
  /** `delta / baseline * 100`, rounded to one decimal; null when baseline is 0. */
  percent: number | null
  tolerancePercent: number
  status: "regressed" | "improved" | "stable"
}

export type PerfArtifactKind = "report" | "budgets" | "baseline" | "db" | "lighthouse" | "k6" | "autocannon"

/** One artifact the audit accepted, and how much it contributed. */
export interface PerfArtifactSummary {
  path: string
  kind: PerfArtifactKind
  tool: string
  metrics: number
}

/** An artifact that was found but could not be trusted; its metrics stay unchecked. */
export interface PerfArtifactFailure {
  path: string
  reason: string
}

/** A slow query row from a database statistics artifact. */
export interface PerfSlowQuery {
  query: string
  meanTimeMs: number
  calls?: number
  rows?: number
}

/** A table row the exporter flagged as under pressure. */
export interface PerfTablePressure {
  name: string
  /** Sequential scans above the exporter's threshold. */
  seqScans?: number
  sizeMb?: number
  /** Lock waits above the exporter's threshold. */
  locks?: number
}

/** Parsed database statistics artifact. */
export interface PerfDatabaseArtifact {
  path: string
  database?: string
  slowQueryThresholdMs?: number
  /** Absent when the exporter did not report slow queries; an empty array means none. */
  slowQueries?: PerfSlowQuery[]
  /** Absent when the exporter did not report table pressure; an empty array means none. */
  tables?: PerfTablePressure[]
}

/** A baseline artifact: the accepted value of every metric from the previous run. */
export interface PerfBaselineArtifact {
  kind: typeof PERF_BASELINE_KIND
  version: number
  generatedAt?: string
  /** Metric id -> accepted value. */
  metrics: Record<string, number>
}

export const PERF_REPORT_KIND = "nocowboy.perf.report"
export const PERF_BUDGETS_KIND = "nocowboy.perf.budgets"
export const PERF_BASELINE_KIND = "nocowboy.perf.baseline"
export const PERF_DB_KIND = "nocowboy.perf.db"
export const PERF_ARTIFACT_VERSION = 1

/**
 * Conventional locations. An artifact is discovered by its `kind` anywhere in
 * the tree; these paths are the documented defaults, and a malformed file at
 * one of them is reported as a failure instead of being silently skipped.
 */
export const PERF_DEFAULT_PATHS = {
  report: "perf/report.json",
  budgets: "perf/budgets.json",
  baseline: "perf/baseline.json",
  db: "perf/db.json",
} as const

/** Coarse group of findings used to derive coverage rows. */
type PerfRowKind = "metrics" | "static" | "reused" | "budgets" | "trend"

/** A coverage row definition; status and counts are derived from the analysis. */
export interface PerfCoverageRow {
  id: string
  title: string
  kind: PerfRowKind
  /** Catalog metric ids this row covers; empty for static/reused rows. */
  metrics: readonly string[]
  /** What the row needs when nothing was measured. */
  needs: string
  /** For a reused row: the rule whose findings the owning domain already produced. */
  reusedRule?: string
}

/** Rows of the coverage table. Order is stable and follows the domain brief. */
export const PERF_COVERAGE_ROWS: readonly PerfCoverageRow[] = [
  {
    id: "frontend.cwv",
    title: "Core Web Vitals",
    kind: "metrics",
    metrics: ["web.lcp", "web.inp", "web.cls"],
    needs: "no Core Web Vitals artifact (Lighthouse JSON or a nocowboy.perf.report)",
  },
  {
    id: "frontend.bundle",
    title: "Bundle size and code splitting",
    kind: "metrics",
    metrics: ["web.bundle.initialKb", "web.bundle.largestChunkKb"],
    needs: "no build-stats artifact (initial and largest chunk sizes)",
  },
  {
    id: "frontend.render",
    title: "Hydration and rendering mode",
    kind: "metrics",
    metrics: ["web.hydrationMs"],
    needs: "no runtime render artifact (SSR/ISR/CSR mode and hydration time)",
  },
  {
    id: "frontend.assets",
    title: "Images, fonts, render-blocking scripts",
    kind: "static",
    metrics: [],
    needs: "no HTML or CSS in the tree",
  },
  {
    id: "api.latency",
    title: "API latency p50/p95/p99",
    kind: "metrics",
    metrics: ["api.latency.p50", "api.latency.p95", "api.latency.p99"],
    needs: "no load-test artifact (k6 summary, autocannon result or a nocowboy.perf.report)",
  },
  {
    id: "api.throughput",
    title: "Throughput and error rate",
    kind: "metrics",
    metrics: ["api.throughput", "api.errorRate"],
    needs: "no load-test artifact (k6 summary, autocannon result or a nocowboy.perf.report)",
  },
  {
    id: "api.query-count",
    title: "Queries per request",
    kind: "metrics",
    metrics: ["api.queryCount"],
    needs: "no request-trace artifact (query count per request)",
  },
  {
    id: "api.n-plus-one",
    title: "N+1 query pattern",
    kind: "reused",
    metrics: [],
    needs: "no database-domain findings supplied; run the db domain in the same audit",
    reusedRule: "db/n-plus-one",
  },
  {
    id: "db.slow-queries",
    title: "Slow queries",
    kind: "metrics",
    metrics: ["db.slowQueries"],
    needs: "no database statistics artifact (per-query mean time)",
  },
  {
    id: "db.indexes",
    title: "Missing indexes",
    kind: "reused",
    metrics: [],
    needs: "no database-domain findings supplied; run the db domain in the same audit",
    reusedRule: "db/missing-index",
  },
  {
    id: "db.full-scans",
    title: "Full table scans",
    kind: "metrics",
    metrics: ["db.seqScans"],
    needs: "no database statistics artifact (per-table sequential scans)",
  },
  {
    id: "db.locks",
    title: "Lock waits",
    kind: "metrics",
    metrics: ["db.locks"],
    needs: "no database statistics artifact (per-table lock waits)",
  },
  {
    id: "db.table-size",
    title: "Table size",
    kind: "metrics",
    metrics: ["db.largestTableMb"],
    needs: "no database statistics artifact (per-table size)",
  },
  {
    id: "db.pool",
    title: "Connection-pool utilisation",
    kind: "metrics",
    metrics: ["db.poolUtilization"],
    needs: "no pool-metrics artifact (utilisation ratio)",
  },
  {
    id: "memory.heap",
    title: "Peak heap",
    kind: "metrics",
    metrics: ["mem.heapPeakMb"],
    needs: "no memory artifact (peak heap)",
  },
  {
    id: "memory.leaks",
    title: "Heap growth (leaks)",
    kind: "metrics",
    metrics: ["mem.growthMbPerHour"],
    needs: "no soak-test artifact (heap growth per hour)",
  },
  {
    id: "startup.cold",
    title: "Startup and cold start",
    kind: "metrics",
    metrics: ["start.coldMs", "start.warmMs"],
    needs: "no startup artifact (cold and warm start time)",
  },
  {
    id: "startup.jobs",
    title: "Background jobs",
    kind: "metrics",
    metrics: ["queue.depth"],
    needs: "no queue-metrics artifact (queue depth)",
  },
  {
    id: "resources.cpu",
    title: "CPU",
    kind: "metrics",
    metrics: ["cpu.percent"],
    needs: "no resource artifact (CPU utilisation)",
  },
  {
    id: "resources.io",
    title: "I/O and network",
    kind: "metrics",
    metrics: ["io.waitMs", "net.egressKb"],
    needs: "no resource artifact (I/O wait and egress per request)",
  },
  {
    id: "resources.cache",
    title: "Cache hit rate",
    kind: "metrics",
    metrics: ["cache.hitRate"],
    needs: "no cache-metrics artifact (hit rate)",
  },
  {
    id: "budgets",
    title: "Budget coverage",
    kind: "budgets",
    metrics: [],
    needs: "no metric was measured, so no budget could be evaluated",
  },
  {
    id: "trend",
    title: "Trend against the baseline",
    kind: "trend",
    metrics: [],
    needs: "no nocowboy.perf.baseline artifact (perf/baseline.json)",
  },
]

/** Human-only checks the audit cannot execute. */
export const PERF_MANUAL_CONTROLS: ReadonlyArray<{ id: string; title: string }> = [
  {
    id: "field-cwv",
    title: "field Core Web Vitals from real users (CrUX/RUM), not a lab run (attestation)",
  },
  { id: "production-load", title: "load test at production traffic and data volume (attestation)" },
  { id: "device-matrix", title: "measurement on the slowest supported device and network (attestation)" },
]

/** The full result of the performance domain. */
export interface PerfAuditResult extends DomainResult {
  measurements: PerfMeasurement[]
  /** One outcome per measured metric that has a budget (catalog or declared). */
  budgets: PerfBudgetOutcome[]
  /** Measured metrics with no budget at all; reported, never silently accepted. */
  unbudgeted: PerfMeasurement[]
  /** Baseline comparison for every measured metric the baseline also has. */
  trend: PerfTrendOutcome[]
  /** Baseline metrics this run did not measure. */
  trendMissing: string[]
  artifacts: PerfArtifactSummary[]
  failures: PerfArtifactFailure[]
  /** Findings the owning domain already produced (N+1, missing index). */
  reused: Array<{ ruleId: string; findings: AuditFinding[] }>
  blocking: readonly string[]
}
