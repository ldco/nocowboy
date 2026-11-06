/** Pure metric arithmetic. No filesystem, no process. */

import {
  METRIC_DIRECTION,
  type AuditRunRecord,
  type MetricComparison,
  type MetricKey,
  type MetricRatio,
  type MetricSet,
  type MetricTrend,
} from "./types"

const TREND_EPSILON = 1e-9

function ratio(numerator: number, denominator: number): MetricRatio {
  return {
    value: denominator > 0 ? numerator / denominator : null,
    numerator,
    denominator,
  }
}

/** DER/ADR/FPSR for one run, computed from its own counters. */
export function deriveMetrics(run: AuditRunRecord): MetricSet {
  return {
    der: ratio(run.escapedDefects, run.escapedDefects + run.caughtDefects),
    adr: ratio(run.adversarialConfirmed, run.adversarialTotal),
    fpsr: ratio(run.falsePositives, run.findings),
  }
}

/** Arithmetic mean of the defined values; null when nothing is defined. */
export function mean(values: readonly (number | null)[]): number | null {
  const defined = values.filter((value): value is number => value !== null)
  if (defined.length === 0) return null
  return defined.reduce((sum, value) => sum + value, 0) / defined.length
}

/** Compare a metric against its baseline using the metric's preferred direction. */
export function compareMetric(key: MetricKey, current: number | null, baseline: number | null): MetricComparison {
  const delta = current === null || baseline === null ? null : current - baseline
  let trend: MetricTrend = "unknown"
  if (delta !== null) {
    if (Math.abs(delta) <= TREND_EPSILON) {
      trend = "stable"
    } else {
      const lowerIsBetter = METRIC_DIRECTION[key] === "lower"
      trend = delta < 0 === lowerIsBetter ? "improving" : "worsening"
    }
  }
  return { key, current, baseline, delta, trend }
}

/** Split a metric set into its three ratios in stable key order. */
export function metricValues(metrics: MetricSet): Record<MetricKey, number | null> {
  return {
    der: metrics.der.value,
    adr: metrics.adr.value,
    fpsr: metrics.fpsr.value,
  }
}
