/**
 * Semantic corpus metrics and the promotion gate.
 *
 * The counters come from a corpus run; the arithmetic is deterministic:
 *
 *   FPSR = falsePositives / findings          (lower is better)
 *   DER  = escapedDefects / (escaped + caught) (lower is better)
 *   ADR  = confirmed defects / expected defects (higher is better)
 *
 * A false positive here is any produced claim that is not a known defect. It is
 * counted whether the verifier rejected it or wrongly confirmed it — a rejected
 * false claim still shows the detector is imprecise, and a wrongly confirmed
 * one is worse. `falseConfirmations` is therefore a separate, louder counter.
 *
 * Promotion is deliberately strict and separate from "the run succeeded": a
 * semantic domain or rule may become blocking only with corpus evidence — at
 * least one clean and one defect case — zero false positives, zero false
 * confirmations and every known defect caught. One false positive costs more
 * trust than any number of misses, so it alone keeps a scope in hypothesis.
 *
 * Pure: no filesystem, no clock, no model.
 */

import { createHash } from "node:crypto"
import {
  compareMetric,
  type MetricComparison,
  type MetricKey,
  type MetricRatio,
  type MetricSet,
} from "../../metrics"

/** Counters extracted from one corpus run. All non-negative integers. */
export interface SemanticCounters {
  /** Semantic findings produced (hypothesis + confirmed). */
  findings: number
  /** Findings that are not a known defect, rejected or wrongly confirmed. */
  falsePositives: number
  /** Known defects the verifier confirmed. */
  caughtDefects: number
  /** Known defects not confirmed (missed by the agent or refuted by the verifier). */
  escapedDefects: number
  /** Known-defect probes in the corpus. */
  adversarialTotal: number
  /** Probes the verifier confirmed (equals caughtDefects). */
  adversarialConfirmed: number
  /** False findings a verifier wrongly promoted to confirmed. */
  falseConfirmations: number
}

export interface SemanticCaseCounts {
  cases: number
  cleanCases: number
  defectCases: number
}

export type SemanticPromotionKind = "domain" | "rule" | "stack"

export interface SemanticScopeStats extends SemanticCounters, SemanticCaseCounts {
  kind: SemanticPromotionKind
  /** Domain id, or the semantic rule id for a rule scope. */
  target: string
}

/** Outcome of the native project gates declared by corpus cases. */
export interface SemanticNativeGateSummary {
  /** Gates an injected runner actually executed. */
  run: number
  passed: number
  failed: number
  /** Declared gates with no runner configured, or a runner that could not launch. */
  notRun: number
}

export interface SemanticCorpusReport extends SemanticCounters, SemanticCaseCounts {
  metrics: MetricSet
  /** One row per domain, sorted. */
  domains: SemanticScopeStats[]
  /** One row per semantic rule id, sorted. */
  rules: SemanticScopeStats[]
  /** One row per StackPack the corpus exercises, sorted. */
  stacks: SemanticScopeStats[]
  /** Confirmed findings that landed on a clean case. Must be zero. */
  cleanConfirmations: number
  /** Every case produced a completed agent run. */
  allChecked: boolean
  /** Native project gates declared and executed by the injected runner. */
  nativeGates: SemanticNativeGateSummary
  /** Verifier soundness: no false claim became confirmed and no gate failed. */
  ok: boolean
}

export interface PromotionDecision {
  kind: SemanticPromotionKind
  target: string
  promotable: boolean
  reasons: string[]
  counters: SemanticScopeStats
}

function ratio(numerator: number, denominator: number): MetricRatio {
  return { value: denominator > 0 ? numerator / denominator : null, numerator, denominator }
}

/** FPSR/DER/ADR for one counter set. */
export function deriveSemanticMetrics(counters: SemanticCounters): MetricSet {
  return {
    der: ratio(counters.escapedDefects, counters.escapedDefects + counters.caughtDefects),
    adr: ratio(counters.adversarialConfirmed, counters.adversarialTotal),
    fpsr: ratio(counters.falsePositives, counters.findings),
  }
}

export function metricValues(metrics: MetricSet): Record<MetricKey, number | null> {
  return { der: metrics.der.value, adr: metrics.adr.value, fpsr: metrics.fpsr.value }
}

/** A scope may gate a merge only when its corpus evidence is complete and clean. */
export function promoteScope(stats: SemanticScopeStats): PromotionDecision {
  const reasons: string[] = []
  if (stats.cases === 0) reasons.push("no corpus evidence")
  if (stats.cleanCases === 0) reasons.push("no clean corpus case")
  if (stats.defectCases === 0) reasons.push("no defect corpus case")
  if (stats.falsePositives > 0) reasons.push(`${stats.falsePositives} false positive finding(s) on the corpus`)
  if (stats.falseConfirmations > 0) reasons.push(`${stats.falseConfirmations} false confirmation(s) on the corpus`)
  if (stats.escapedDefects > 0) reasons.push(`${stats.escapedDefects} known defect(s) not confirmed`)
  return { kind: stats.kind, target: stats.target, promotable: reasons.length === 0, reasons, counters: stats }
}

/**
 * Promotion decisions for every domain and semantic rule, sorted by kind then
 * target. Verifier soundness is global: one false confirmation anywhere blocks
 * every scope, because the verifier is the same component for all of them.
 */
export function evaluatePromotion(
  report: Pick<
    SemanticCorpusReport,
    "domains" | "rules" | "ok" | "falseConfirmations" | "cleanConfirmations" | "nativeGates"
  >,
): PromotionDecision[] {
  const global: string[] = []
  if (!report.ok) global.push("the verifier is not sound on this iteration")
  if (report.falseConfirmations > 0) global.push(`${report.falseConfirmations} false confirmation(s) anywhere in the corpus`)
  if (report.cleanConfirmations > 0) global.push(`${report.cleanConfirmations} confirmed finding(s) on clean cases`)
  if (report.nativeGates.failed > 0) global.push(`${report.nativeGates.failed} native gate(s) failed`)
  return [...report.domains, ...report.rules]
    .map((stats) => {
      const decision = promoteScope(stats)
      if (global.length === 0) return decision
      return { ...decision, promotable: false, reasons: [...decision.reasons, ...global] }
    })
    .sort((left, right) => left.kind.localeCompare(right.kind) || left.target.localeCompare(right.target))
}

/** One persisted trend record. No timestamp: identical runs produce identical bytes. */
export interface SemanticTrendRecord {
  /** SHA-256 of the compared payload; the only identity a trend needs. */
  id: string
  cases: number
  cleanCases: number
  defectCases: number
  findings: number
  falsePositives: number
  caughtDefects: number
  escapedDefects: number
  adversarialTotal: number
  adversarialConfirmed: number
  falseConfirmations: number
  ok: boolean
  metrics: MetricSet
  scopes: SemanticScopeStats[]
}

/**
 * A stable record id derived only from the compared counters. Two runs of the
 * same corpus with the same agent and verifier are the same record, so the
 * trend does not grow when CI re-runs an unchanged tree.
 */
export function semanticTrendId(payload: Omit<SemanticTrendRecord, "id">): string {
  return `sc_${createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16)}`
}

export function createSemanticTrendRecord(report: SemanticCorpusReport): SemanticTrendRecord {
  const payload: Omit<SemanticTrendRecord, "id"> = {
    cases: report.cases,
    cleanCases: report.cleanCases,
    defectCases: report.defectCases,
    findings: report.findings,
    falsePositives: report.falsePositives,
    caughtDefects: report.caughtDefects,
    escapedDefects: report.escapedDefects,
    adversarialTotal: report.adversarialTotal,
    adversarialConfirmed: report.adversarialConfirmed,
    falseConfirmations: report.falseConfirmations,
    ok: report.ok,
    metrics: report.metrics,
    scopes: [...report.domains, ...report.rules].sort(
      (left, right) => left.kind.localeCompare(right.kind) || left.target.localeCompare(right.target),
    ),
  }
  return { id: semanticTrendId(payload), ...payload }
}

export interface SemanticTrendComparison {
  previousId: string | null
  currentId: string
  comparisons: Record<MetricKey, MetricComparison>
  /** Metrics that got worse against the previous run. */
  degraded: MetricKey[]
  regressed: boolean
}

/**
 * Compare a run against the previous record. This is the regression gate: a new
 * prompt/model must not move FPSR or DER up, or ADR down.
 */
export function compareSemanticTrend(
  current: SemanticTrendRecord,
  previous: SemanticTrendRecord | undefined,
): SemanticTrendComparison {
  const currentValues = metricValues(current.metrics)
  const comparisons = Object.fromEntries(
    (["der", "adr", "fpsr"] as const).map((key) => [
      key,
      compareMetric(key, currentValues[key], previous ? metricValues(previous.metrics)[key] : null),
    ]),
  ) as Record<MetricKey, MetricComparison>
  const degraded = (["der", "adr", "fpsr"] as const).filter((key) => comparisons[key].trend === "worsening")
  return {
    previousId: previous?.id ?? null,
    currentId: current.id,
    comparisons,
    degraded,
    regressed: degraded.length > 0,
  }
}

/** One-line promotion reason for a scope, used by both text and JSON output. */
export function promotionSummary(decision: PromotionDecision): string {
  return decision.promotable ? "promotable" : `blocked (${decision.reasons.join("; ")})`
}

