/**
 * Audit-quality metric contracts.
 *
 * Metrics describe the audit itself, not the audited code:
 *
 *   DER  — Defect Escape Rate: confirmed defects that escaped an audit PASS
 *          divided by all defects evaluated (escaped + caught). Lower is better.
 *   ADR  — Adversarial Detection Rate: adversarial probes that confirmed a real
 *          defect divided by probes issued. Higher is better.
 *   FPSR — False Positive Share Rate: findings later refuted divided by all
 *          findings. Lower is better.
 *
 * Every number is derived from persisted run records, so a trend and a
 * comparison baseline are computable without re-parsing reports.
 */

export const AUDIT_VERDICTS = ["pass", "fail"] as const
export type AuditVerdict = (typeof AUDIT_VERDICTS)[number]

/** One completed audit run. Counts are non-negative integers. */
export interface AuditRunRecord {
  /** Stable run id; duplicate ids are rejected by the store. */
  id: string
  /** ISO-8601 timestamp. */
  at: string
  verdict: AuditVerdict
  /** Findings emitted by the run. Denominator of FPSR. */
  findings: number
  /** Findings later confirmed as false positives. Numerator of FPSR. */
  falsePositives: number
  /** Confirmed defects that escaped a PASS. Numerator of DER. */
  escapedDefects: number
  /** Confirmed defects the audit caught. Denominator component of DER. */
  caughtDefects: number
  /** Adversarial probes issued. Denominator of ADR. */
  adversarialTotal: number
  /** Adversarial probes that confirmed a defect. Numerator of ADR. */
  adversarialConfirmed: number
}

/** A ratio with the counts that produced it; `value` is null when undefined. */
export interface MetricRatio {
  value: number | null
  numerator: number
  denominator: number
}

export type MetricKey = "der" | "adr" | "fpsr"

export const METRIC_KEYS: readonly MetricKey[] = ["der", "adr", "fpsr"]

/** Which direction is an improvement for each metric. */
export const METRIC_DIRECTION: Record<MetricKey, "lower" | "higher"> = {
  der: "lower",
  adr: "higher",
  fpsr: "lower",
}

export interface MetricSet {
  der: MetricRatio
  adr: MetricRatio
  fpsr: MetricRatio
}

export type MetricTrend = "improving" | "worsening" | "stable" | "unknown"

export interface MetricComparison {
  key: MetricKey
  current: number | null
  baseline: number | null
  delta: number | null
  trend: MetricTrend
}

/** Mean of the prior runs used as the comparison point. */
export interface MetricsBaseline {
  /** Number of prior runs the baseline was computed from. */
  runs: number
  der: number | null
  adr: number | null
  fpsr: number | null
}

export interface MetricsReport {
  /** The run the metrics describe. */
  run: AuditRunRecord
  current: MetricSet
  baseline: MetricsBaseline
  comparison: Record<MetricKey, MetricComparison>
  /** Total runs persisted at report time. */
  historySize: number
}

export interface MetricsReportOptions {
  /** Report on this run instead of the latest one. */
  runId?: string
  /** Number of prior runs averaged into the baseline (default 5). */
  baselineWindow?: number
}
