/**
 * Performance budgets and the trend against the previous run.
 *
 * Two questions, two verdicts:
 *
 *   budget — is the measured value above the ceiling the project (or a
 *            published standard) set? A breach states the absolute overage and
 *            the percentage of the budget.
 *   trend  — did the value move against its direction beyond the tolerance of
 *            the baseline? A regression states the absolute delta and the
 *            percentage of the baseline.
 *
 * A percentage is `null` when its denominator is zero: dividing by a zero
 * budget or a zero baseline would produce Infinity, so the finding carries the
 * absolute delta and says the percentage is undefined instead of inventing one.
 *
 * Pure: no filesystem, no engine.
 */

import { createFinding, type AuditFinding } from "../finding"
import {
  PERF_LANGUAGE,
  PERF_METRIC_LIST,
  PERF_RULE_IDS,
  PERF_RULE_VERSION,
  perfMetric,
  type PerfBaselineArtifact,
  type PerfBudgetDeclaration,
  type PerfBudgetOutcome,
  type PerfDirection,
  type PerfMeasurement,
  type PerfTrendOutcome,
  type PerfUnit,
  type ResolvedPerfBudget,
  PERF_BASELINE_KIND,
  PERF_ARTIFACT_VERSION,
} from "./types"

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/** Render a value with its unit, at the precision the unit deserves. */
export function formatMetricValue(value: number, unit: PerfUnit): string {
  const digits = unit === "ratio" ? 3 : 2
  const rounded = roundTo(value, digits)
  switch (unit) {
    case "ms":
      return `${rounded} ms`
    case "kb":
      return `${rounded} KB`
    case "mb":
      return `${rounded} MB`
    case "per-second":
      return `${rounded}/s`
    case "percent":
      return `${rounded}%`
    case "count":
    case "ratio":
      return String(rounded)
  }
}

/** Signed percentage with one decimal; `undefined` when the denominator is zero. */
export function formatPercent(percent: number | null): string {
  if (percent === null) return "percentage undefined (zero denominator)"
  return `${percent >= 0 ? "+" : ""}${percent.toFixed(1)}%`
}

function percentOf(delta: number, denominator: number): number | null {
  if (denominator === 0) return null
  return roundTo((delta / denominator) * 100, 1)
}

function metricTolerance(metric: string): number {
  return perfMetric(metric)?.regressionTolerancePercent ?? 0
}

/**
 * Merge declared budgets over the catalog defaults.
 *
 * Only metrics with a published threshold have a default; a declared budget
 * always wins and is attributed to the artifact that declared it, so the report
 * can tell a project target from a standard.
 */
export function resolvePerfBudgets(
  declared: ReadonlyArray<{ path: string; budgets: readonly PerfBudgetDeclaration[] }>,
): ResolvedPerfBudget[] {
  const budgets = new Map<string, ResolvedPerfBudget>()
  for (const definition of PERF_METRIC_LIST) {
    if (definition.defaultMax === undefined) continue
    budgets.set(definition.id, {
      metric: definition.id,
      max: definition.defaultMax,
      maxRegressionPercent: definition.regressionTolerancePercent,
      source: `catalog threshold (${definition.title})`,
      declared: false,
    })
  }
  for (const declaration of declared) {
    for (const budget of declaration.budgets) {
      const definition = perfMetric(budget.metric)
      // A resolved budget is a ceiling. A higher-is-better metric has no
      // ceiling: the artifact parser refuses such a declaration with a named
      // failure, and this guard keeps a hand-built declaration from becoming a
      // breach on an improvement. The metric then stays `unbudgeted`.
      if (!definition || definition.direction !== "lower") continue
      budgets.set(budget.metric, {
        metric: budget.metric,
        max: budget.max,
        maxRegressionPercent: budget.maxRegressionPercent ?? metricTolerance(budget.metric),
        source: `${declaration.path} (declared)`,
        declared: true,
      })
    }
  }
  const order = new Map(PERF_METRIC_LIST.map((definition, index) => [definition.id, index]))
  return [...budgets.values()].sort(
    (left, right) => (order.get(left.metric) ?? 0) - (order.get(right.metric) ?? 0),
  )
}

/** Evaluate every measured metric that has a budget. */
export function evaluatePerfBudgets(
  measurements: readonly PerfMeasurement[],
  budgets: readonly ResolvedPerfBudget[],
): PerfBudgetOutcome[] {
  const byMetric = new Map(budgets.map((budget) => [budget.metric, budget]))
  const outcomes: PerfBudgetOutcome[] = []
  for (const measurement of measurements) {
    const budget = byMetric.get(measurement.metric)
    const definition = perfMetric(measurement.metric)
    if (!budget || !definition) continue
    // `max` is a ceiling, so only a lower-is-better metric can be evaluated:
    // the trend path already honours direction, and the budget path must not
    // disagree with it. `resolvePerfBudgets` never produces such a budget; this
    // guard closes the exported-function path as well.
    if (definition.direction !== "lower") continue
    const delta = roundTo(measurement.value - budget.max, definition.unit === "ratio" ? 3 : 2)
    outcomes.push({
      metric: measurement.metric,
      value: measurement.value,
      unit: definition.unit,
      max: budget.max,
      delta,
      percent: percentOf(delta, budget.max),
      status: measurement.value > budget.max ? "exceeded" : "pass",
      source: budget.source,
    })
  }
  return outcomes
}

/** Measured metrics with no declared budget and no published threshold. */
export function unbudgetedMeasurements(
  measurements: readonly PerfMeasurement[],
  budgets: readonly ResolvedPerfBudget[],
): PerfMeasurement[] {
  const known = new Set(budgets.map((budget) => budget.metric))
  return measurements.filter((measurement) => !known.has(measurement.metric))
}

interface PerfTrendEvaluation {
  outcomes: PerfTrendOutcome[]
  /** Baseline metrics this run did not measure. */
  missing: string[]
}

function trendDirection(direction: PerfDirection, delta: number, tolerancePercent: number, percent: number | null): PerfTrendOutcome["status"] {
  // A zero denominator has no percentage, so the absolute direction decides.
  if (percent === null) {
    if (delta === 0) return "stable"
    const worse = direction === "lower" ? delta > 0 : delta < 0
    return worse ? "regressed" : "improved"
  }
  if (direction === "lower") {
    if (percent > tolerancePercent) return "regressed"
    if (percent < -tolerancePercent) return "improved"
    return "stable"
  }
  if (percent < -tolerancePercent) return "regressed"
  if (percent > tolerancePercent) return "improved"
  return "stable"
}

/** Compare every measured metric the baseline also knows. */
export function evaluatePerfTrend(
  measurements: readonly PerfMeasurement[],
  baseline: { path: string; metrics: Record<string, number> } | undefined,
  budgets: readonly ResolvedPerfBudget[],
): PerfTrendEvaluation {
  if (!baseline) return { outcomes: [], missing: [] }
  const byMetric = new Map(budgets.map((budget) => [budget.metric, budget]))
  const measured = new Map(measurements.map((measurement) => [measurement.metric, measurement]))
  const outcomes: PerfTrendOutcome[] = []
  for (const measurement of measurements) {
    const previous = baseline.metrics[measurement.metric]
    const definition = perfMetric(measurement.metric)
    if (previous === undefined || !definition) continue
    const delta = roundTo(measurement.value - previous, definition.unit === "ratio" ? 3 : 2)
    const percent = percentOf(delta, previous)
    const tolerancePercent = byMetric.get(measurement.metric)?.maxRegressionPercent ?? definition.regressionTolerancePercent
    outcomes.push({
      metric: measurement.metric,
      unit: definition.unit,
      current: measurement.value,
      baseline: previous,
      delta,
      percent,
      tolerancePercent,
      status: trendDirection(definition.direction, delta, tolerancePercent, percent),
    })
  }
  const missing = Object.keys(baseline.metrics)
    .filter((metric) => !measured.has(metric))
    .sort()
  return { outcomes, missing }
}

/** Findings for every budget breach. One artifact path, one metric, one id. */
export function budgetFindings(
  outcomes: readonly PerfBudgetOutcome[],
  measurements: readonly PerfMeasurement[],
): AuditFinding[] {
  const byMetric = new Map(measurements.map((measurement) => [measurement.metric, measurement]))
  const findings: AuditFinding[] = []
  for (const outcome of outcomes) {
    if (outcome.status !== "exceeded") continue
    const measurement = byMetric.get(outcome.metric)
    if (!measurement) continue
    const definition = perfMetric(outcome.metric)
    findings.push(
      createFinding({
        language: PERF_LANGUAGE,
        ruleId: PERF_RULE_IDS.budgetExceeded,
        ruleVersion: PERF_RULE_VERSION,
        severity: "error",
        confidence: "confirmed",
        detector: "deterministic",
        path: measurement.path,
        line: 1,
        symbol: outcome.metric,
        evidence: [
          `measured: ${outcome.metric} = ${formatMetricValue(outcome.value, outcome.unit)} (${measurement.path}, tool ${measurement.tool})`,
          `budget: ${formatMetricValue(outcome.max, outcome.unit)} (${outcome.source})`,
          `over budget: ${formatMetricValue(outcome.delta, outcome.unit)} (${formatPercent(outcome.percent)})`,
        ],
        repro: `re-run the measurement behind ${measurement.path} and compare ${outcome.metric} with ${outcome.source}`,
        message: `${outcome.metric} ${formatMetricValue(outcome.value, outcome.unit)} exceeds its ${formatMetricValue(outcome.max, outcome.unit)} budget by ${formatMetricValue(outcome.delta, outcome.unit)} (${formatPercent(outcome.percent)})${definition ? ` [${definition.title}]` : ""}`,
      }),
    )
  }
  return findings
}

/** Findings for every regression against the baseline. */
export function trendFindings(
  outcomes: readonly PerfTrendOutcome[],
  measurements: readonly PerfMeasurement[],
  baselinePath: string,
): AuditFinding[] {
  const byMetric = new Map(measurements.map((measurement) => [measurement.metric, measurement]))
  const findings: AuditFinding[] = []
  for (const outcome of outcomes) {
    if (outcome.status !== "regressed") continue
    const measurement = byMetric.get(outcome.metric)
    const definition = perfMetric(outcome.metric)
    if (!measurement || !definition) continue
    const worse = definition.direction === "lower" ? "above" : "below"
    const delta = Math.abs(outcome.delta)
    findings.push(
      createFinding({
        language: PERF_LANGUAGE,
        ruleId: PERF_RULE_IDS.regression,
        ruleVersion: PERF_RULE_VERSION,
        severity: "warning",
        confidence: "confirmed",
        detector: "deterministic",
        path: measurement.path,
        line: 1,
        symbol: outcome.metric,
        evidence: [
          `measured: ${outcome.metric} = ${formatMetricValue(outcome.current, outcome.unit)} (${measurement.path}, tool ${measurement.tool})`,
          `baseline: ${formatMetricValue(outcome.baseline, outcome.unit)} (${baselinePath})`,
          `change: ${formatMetricValue(delta, outcome.unit)} (${formatPercent(outcome.percent)}), tolerance ${outcome.tolerancePercent.toFixed(1)}%`,
          `direction: ${definition.direction} is better`,
        ],
        repro: `re-run the measurement behind ${measurement.path} and compare ${outcome.metric} with the baseline in ${baselinePath}`,
        message: `${outcome.metric} ${formatMetricValue(outcome.current, outcome.unit)} is ${formatMetricValue(delta, outcome.unit)} (${formatPercent(outcome.percent)}) ${worse} the baseline ${formatMetricValue(outcome.baseline, outcome.unit)}, beyond the ${outcome.tolerancePercent.toFixed(1)}% tolerance`,
      }),
    )
  }
  return findings
}

/** Build the baseline artifact from this run's accepted measurements. */
export function createPerfBaseline(
  measurements: readonly PerfMeasurement[],
  generatedAt?: string,
): PerfBaselineArtifact {
  const byMetric = new Map(measurements.map((measurement) => [measurement.metric, measurement.value]))
  const metrics: Record<string, number> = {}
  for (const definition of PERF_METRIC_LIST) {
    const value = byMetric.get(definition.id)
    if (value !== undefined) metrics[definition.id] = value
  }
  return {
    kind: PERF_BASELINE_KIND,
    version: PERF_ARTIFACT_VERSION,
    ...(generatedAt === undefined ? {} : { generatedAt }),
    metrics,
  }
}

/** Serialize a baseline artifact with a stable key order and trailing newline. */
export function formatPerfBaseline(baseline: PerfBaselineArtifact): string {
  return JSON.stringify(baseline, null, 2) + "\n"
}
