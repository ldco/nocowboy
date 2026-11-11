/**
 * Audit quality gate (release-blocking, 0 LLM).
 *
 * An agent audit may gate a release only when its detectors have measured
 * precision and recall. The semantic corpus supplies the counters per domain
 * and per StackPack; this module turns them into the release verdict:
 *
 *   precision = 1 - FPSR          (higher is better)
 *   recall    = caught / expected (higher is better; 1 - DER)
 *   FPSR      = falsePositives / findings (lower is better)
 *
 * A low-scoring scope blocks the release even when every individual corpus run
 * "passed": an audit that misses defects or invents them must not be the last
 * gate before publishing. Thresholds are explicit and overridable, never
 * inferred from the current numbers (that would make any score pass).
 *
 * Pure: counters in, verdict out. The corpus run itself is deterministic and
 * uses an injected reference agent, so this gate never calls a model.
 */

import {
  deriveSemanticMetrics,
  type SemanticCorpusReport,
  type SemanticScopeStats,
} from "../semantic/corpus/metrics"

export interface QualityTargets {
  /** Minimum precision (1 - FPSR) per scope and overall. */
  precision: number
  /** Minimum recall (caught / expected) per scope and overall. */
  recall: number
  /** Maximum FPSR per scope and overall. */
  fpsr: number
}

/**
 * Release floors.
 *
 * These are the minimum measured evidence a scope may have before it can gate a
 * release: at least half of what it reports must be real, at least 80% of known
 * defects must be caught, and no more than half of its findings may be false.
 * They are deliberately floors, not an aspiration: the semantic corpus measures
 * detector precision before the adversarial verifier, and a rejected false
 * claim is still noise. The real regression bar is the persisted quality trend
 * (`scripts/audit-quality-baseline.json`, written by `audit quality-gate`),
 * which refuses any drop below the recorded run.
 *
 * A project raises the bar with `.nocowboy/audit-quality.json`; it never
 * lowers it silently — the file is explicit and reviewable.
 */
export const DEFAULT_QUALITY_TARGETS: QualityTargets = {
  precision: 0.5,
  recall: 0.8,
  fpsr: 0.5,
}

/** The only keys an override file may carry; anything else is a typo. */
const TARGET_FIELDS: ReadonlySet<string> = new Set(["precision", "recall", "fpsr"])

interface QualityScopeResult {
  target: string
  kind: "overall" | "domain" | "stack"
  cases: number
  precision: number | null
  recall: number | null
  fpsr: number | null
  ok: boolean
  problems: string[]
}

interface QualityGateResult {
  ok: boolean
  targets: QualityTargets
  overall: QualityScopeResult
  domains: QualityScopeResult[]
  stacks: QualityScopeResult[]
  problems: string[]
}

function ratio(value: number | null): number | null {
  return value === null || Number.isNaN(value) ? null : value
}

function scopeResult(
  target: string,
  kind: QualityScopeResult["kind"],
  stats: SemanticScopeStats,
  targets: QualityTargets,
): QualityScopeResult {
  const metrics = deriveSemanticMetrics(stats)
  const precision = metrics.fpsr.value === null ? null : 1 - metrics.fpsr.value
  const recall = metrics.der.value === null ? null : 1 - metrics.der.value
  const fpsr = ratio(metrics.fpsr.value)
  const problems: string[] = []
  if (stats.cases === 0) problems.push("no corpus evidence")
  if (stats.falseConfirmations > 0) problems.push(`${stats.falseConfirmations} false confirmation(s)`)
  if (precision !== null && precision < targets.precision) {
    problems.push(`precision ${precision.toFixed(3)} < target ${targets.precision}`)
  }
  if (recall !== null && recall < targets.recall) {
    problems.push(`recall ${recall.toFixed(3)} < target ${targets.recall}`)
  }
  if (fpsr !== null && fpsr > targets.fpsr) {
    problems.push(`FPSR ${fpsr.toFixed(3)} > target ${targets.fpsr}`)
  }
  return { target, kind, cases: stats.cases, precision, recall, fpsr, ok: problems.length === 0, problems }
}

function overallResult(report: SemanticCorpusReport, targets: QualityTargets): QualityScopeResult {
  const precision = report.metrics.fpsr.value === null ? null : 1 - report.metrics.fpsr.value
  const recall = report.metrics.der.value === null ? null : 1 - report.metrics.der.value
  const fpsr = ratio(report.metrics.fpsr.value)
  const problems: string[] = []
  if (!report.ok) problems.push("the verifier is not sound on this corpus run")
  if (report.falseConfirmations > 0) problems.push(`${report.falseConfirmations} false confirmation(s)`)
  if (report.cleanConfirmations > 0) problems.push(`${report.cleanConfirmations} confirmation(s) on clean cases`)
  if (precision !== null && precision < targets.precision) {
    problems.push(`precision ${precision.toFixed(3)} < target ${targets.precision}`)
  }
  if (recall !== null && recall < targets.recall) problems.push(`recall ${recall.toFixed(3)} < target ${targets.recall}`)
  if (fpsr !== null && fpsr > targets.fpsr) problems.push(`FPSR ${fpsr.toFixed(3)} > target ${targets.fpsr}`)
  return {
    target: "overall",
    kind: "overall",
    cases: report.cases,
    precision,
    recall,
    fpsr,
    ok: problems.length === 0,
    problems,
  }
}

/** Evaluate every domain and StackPack scope plus the overall corpus. */
export function evaluateQualityGate(
  report: SemanticCorpusReport,
  targets: QualityTargets = DEFAULT_QUALITY_TARGETS,
): QualityGateResult {
  const overall = overallResult(report, targets)
  const domains = report.domains.map((stats) => scopeResult(stats.target, "domain", stats, targets))
  const stacks = report.stacks.map((stats) => scopeResult(stats.target, "stack", stats, targets))
  const problems: string[] = []
  if (!overall.ok) problems.push(`overall: ${overall.problems.join(", ")}`)
  for (const scope of [...domains, ...stacks]) {
    if (!scope.ok) problems.push(`${scope.kind} ${scope.target}: ${scope.problems.join(", ")}`)
  }
  return { ok: problems.length === 0, targets, overall, domains, stacks, problems }
}

/**
 * Parse threshold overrides from `.nocowboy/audit-quality.json` (strict).
 *
 * A key outside `precision`/`recall`/`fpsr` is rejected, not ignored: a typo
 * (`{"precison":0.9}`) would otherwise silently fall back to the default floor
 * and quietly loosen the release gate. This mirrors the strictness of
 * `parseTargets` in `baseline.ts`, which reads the same field names from the
 * stored trend.
 */
export function parseQualityTargets(value: unknown): QualityTargets {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("audit quality targets must be an object")
  }
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!TARGET_FIELDS.has(key)) throw new Error(`audit quality targets has an unknown field: ${key}`)
  }
  const read = (key: keyof QualityTargets, fallback: number, max: number): number => {
    const raw = record[key]
    if (raw === undefined) return fallback
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > max) {
      throw new Error(`audit quality target ${key} must be a number between 0 and ${max}`)
    }
    return raw
  }
  return {
    precision: read("precision", DEFAULT_QUALITY_TARGETS.precision, 1),
    recall: read("recall", DEFAULT_QUALITY_TARGETS.recall, 1),
    fpsr: read("fpsr", DEFAULT_QUALITY_TARGETS.fpsr, 1),
  }
}

function percent(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`
}

/** Text report for the CLI and the release log. */
export function renderQualityGate(result: QualityGateResult): string {
  const lines = [
    `audit quality gate: ${result.ok ? "PASS" : "FAIL"} (precision ≥ ${result.targets.precision}, recall ≥ ${result.targets.recall}, FPSR ≤ ${result.targets.fpsr})`,
    "",
    `overall: ${result.overall.cases} case(s) — precision ${percent(result.overall.precision)}, recall ${percent(result.overall.recall)}, FPSR ${percent(result.overall.fpsr)}`,
  ]
  lines.push("domains:")
  for (const scope of result.domains) {
    lines.push(
      `  ${scope.target} — ${scope.cases} case(s): precision ${percent(scope.precision)}, recall ${percent(scope.recall)}, FPSR ${percent(scope.fpsr)}${scope.ok ? "" : ` — FAIL: ${scope.problems.join(", ")}`}`,
    )
  }
  lines.push("stacks:")
  for (const scope of result.stacks) {
    lines.push(
      `  ${scope.target} — ${scope.cases} case(s): precision ${percent(scope.precision)}, recall ${percent(scope.recall)}, FPSR ${percent(scope.fpsr)}${scope.ok ? "" : ` — FAIL: ${scope.problems.join(", ")}`}`,
    )
  }
  if (!result.ok) {
    lines.push("", "release blocked:")
    for (const problem of result.problems) lines.push(`  - ${problem}`)
  }
  return lines.join("\n")
}

/** Machine-readable payload for CI. */
export function toQualityGateJson(result: QualityGateResult): Record<string, unknown> {
  return {
    ok: result.ok,
    targets: result.targets,
    overall: result.overall,
    domains: result.domains,
    stacks: result.stacks,
    problems: result.problems,
  }
}
