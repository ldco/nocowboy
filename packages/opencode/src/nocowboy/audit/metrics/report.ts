/**
 * Metrics report: current run vs a comparison baseline.
 *
 * Pure: the report is built from run records supplied by the caller. Persisted
 * history lives in `history.ts` so this module can be imported by the audit
 * report renderer without pulling in `node:fs`.
 */

import { compareMetric, deriveMetrics, mean, metricValues } from "./compute"
import {
  METRIC_DIRECTION,
  METRIC_KEYS,
  type AuditRunRecord,
  type MetricComparison,
  type MetricKey,
  type MetricsBaseline,
  type MetricsReport,
  type MetricsReportOptions,
} from "./types"

const DEFAULT_BASELINE_WINDOW = 5

export const METRIC_LABELS: Record<MetricKey, string> = {
  der: "defect escape rate",
  adr: "adversarial detection",
  fpsr: "false positive rate",
}

export const METRIC_UNITS: Record<MetricKey, string> = {
  der: "defects",
  adr: "probes",
  fpsr: "findings",
}

function windowSize(options: MetricsReportOptions): number {
  const value = options.baselineWindow ?? DEFAULT_BASELINE_WINDOW
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError("metrics baselineWindow must be a positive integer")
  }
  return value
}

/**
 * Build the metrics report for one run.
 *
 * `current` is derived from the selected run alone. `baseline` is the arithmetic
 * mean of up to `baselineWindow` runs immediately before it — the comparison
 * point a trend needs, without letting old history dominate.
 */
export function buildMetricsReport(
  runs: readonly AuditRunRecord[],
  options: MetricsReportOptions = {},
): MetricsReport {
  if (runs.length === 0) throw new RangeError("metrics history is empty; record at least one audit run")
  const limit = windowSize(options)
  const index = options.runId
    ? runs.findIndex((run) => run.id === options.runId)
    : runs.length - 1
  if (index < 0) throw new RangeError(`unknown audit run id: ${options.runId}`)
  const run = runs[index]!
  const current = deriveMetrics(run)
  const prior = runs.slice(Math.max(0, index - limit), index)
  const priorMetrics = prior.map(deriveMetrics)

  const baseline: MetricsBaseline = {
    runs: prior.length,
    der: mean(priorMetrics.map((metrics) => metrics.der.value)),
    adr: mean(priorMetrics.map((metrics) => metrics.adr.value)),
    fpsr: mean(priorMetrics.map((metrics) => metrics.fpsr.value)),
  }
  const currentValues = metricValues(current)
  const comparison = Object.fromEntries(
    METRIC_KEYS.map((key) => [key, compareMetric(key, currentValues[key], baseline[key])]),
  ) as Record<MetricKey, MetricComparison>

  return {
    run,
    current,
    baseline,
    comparison,
    historySize: runs.length,
  }
}

function percent(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`
}

function delta(value: number | null): string {
  if (value === null) return "n/a"
  const points = value * 100
  const sign = points > 0 ? "+" : ""
  return `${sign}${points.toFixed(1)}pp`
}

function count(ratio: { numerator: number; denominator: number }): string {
  return `${ratio.numerator}/${ratio.denominator}`
}

/** Human-readable metrics block appended to the audit text report. */
export function renderMetrics(report: MetricsReport): string {
  const lines: string[] = []
  lines.push(`audit metrics: run ${report.run.id} (${report.run.at}, ${report.run.verdict})`)
  for (const key of METRIC_KEYS) {
    const ratio = report.current[key]
    const direction = METRIC_DIRECTION[key] === "lower" ? "lower is better" : "higher is better"
    lines.push(
      `  ${key.toUpperCase().padEnd(4)} ${METRIC_LABELS[key].padEnd(22)} ${percent(ratio.value).padStart(7)}  ` +
        `(${count(ratio)} ${METRIC_UNITS[key]}; ${direction})`,
    )
  }
  lines.push(
    `  baseline: ${report.baseline.runs} prior run(s)` +
      (report.baseline.runs === 0 ? " — no comparison available" : ""),
  )
  for (const key of METRIC_KEYS) {
    const item = report.comparison[key]
    lines.push(
      `    ${key.toUpperCase().padEnd(4)} ${percent(item.baseline).padStart(7)}  ` +
        `delta ${delta(item.delta).padStart(9)}  ${item.trend}`,
    )
  }
  lines.push(`  history: ${report.historySize} run(s)`)
  return lines.join("\n")
}
