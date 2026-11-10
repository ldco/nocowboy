/**
 * Release quality gate: targets + coverage + trend + the evidence invariant.
 *
 * This is the verdict the release path consumes. It composes the pieces instead
 * of re-deriving them:
 *
 *   - per-domain and per-pack metrics come from `buildCorpusCoverage`;
 *   - targets come from `DEFAULT_QUALITY_TARGETS` or the explicit override file;
 *   - regressions come from the stored baseline (`baseline.ts`);
 *   - the evidence invariant is re-checked over every confirmed finding the
 *     gate was asked to trust.
 *
 * Three outcomes, never two:
 *
 *   pass        every measured scope met its target, nothing regressed, and no
 *               confirmed finding lacked proof;
 *   fail        a metric is below target, a metric regressed against the stored
 *               record, or a confirmed finding has no evidence/repro;
 *   incomplete  a required scope has no corpus. An unmeasured scope is not a
 *               pass — the gate says so and exits non-zero.
 */

import type { AuditFinding } from "../finding"
import {
  DEFAULT_QUALITY_TARGETS,
  type QualityTargets,
} from "./core"
import type { SemanticCorpusRun } from "../semantic/corpus"
import {
  compareQualityBaseline,
  qualityBaselineId,
  type QualityBaselineComparison,
  type QualityBaselineRecord,
  type QualityBaselineScope,
  type BaselineScopeKind,
  type QualityRegression,
} from "./baseline"
import {
  buildCorpusCoverage,
  coverageGapLabel,
  type CorpusCoverage,
  type CorpusCoverageRow,
} from "./coverage"
import { evidenceViolations, type EvidenceViolation } from "./evidence"
import { buildProfileCoverage, type ArtifactMeasurement, type ProfileGateCoverage } from "./profiles"
import type { StackCorpusReport } from "./stack-corpus"

export type ReleaseGateStatus = "pass" | "fail" | "incomplete"

export interface ReleaseQualityGate {
  ok: boolean
  status: ReleaseGateStatus
  targets: QualityTargets
  overall: CorpusCoverageRow
  domains: CorpusCoverageRow[]
  packs: CorpusCoverageRow[]
  profiles: CorpusCoverageRow[]
  coverage: CorpusCoverage
  /** Reasons the gate fails: below target, regression, unfounded confirmation. */
  blocking: string[]
  /** Scopes with no corpus; the gate is incomplete, not passing. */
  gaps: string[]
  /** Declared measurements that did not run (native gates, native artifacts). */
  skipped: string[]
  /** Native gate rows, PM4 and NoCowboy. */
  gates: ProfileGateCoverage[]
  evidence: { checked: number; violations: EvidenceViolation[] }
  trend: QualityBaselineComparison & { recorded: boolean }
}

export interface ReleaseGateInput {
  run: SemanticCorpusRun
  stackCorpus: StackCorpusReport
  targets?: QualityTargets
  /** Trend history, oldest first. Omitted means no baseline was recorded. */
  history?: readonly QualityBaselineRecord[]
  /** Confirmed findings the release artifact will trust. */
  confirmedFindings?: readonly AuditFinding[]
  /** Whatever native artifacts the audit run could observe. */
  artifacts?: readonly ArtifactMeasurement[]
  /** Set when the stored trend could not be read; blocks instead of passing. */
  baselineError?: string
}

export interface ScopeTargetViolation {
  scope: string
  metric: "precision" | "recall" | "fpsr"
  value: number
  target: number
}

function targetViolations(row: CorpusCoverageRow, targets: QualityTargets): string[] {
  const problems: string[] = []
  const metrics = row.metrics
  if (!metrics) return problems
  if (metrics.precision !== null && metrics.precision < targets.precision) {
    problems.push(
      `${row.kind} ${row.target}: precision ${metrics.precision.toFixed(3)} < target ${targets.precision}`,
    )
  }
  if (metrics.recall !== null && metrics.recall < targets.recall) {
    problems.push(`${row.kind} ${row.target}: recall ${metrics.recall.toFixed(3)} < target ${targets.recall}`)
  }
  if (metrics.fpsr !== null && metrics.fpsr > targets.fpsr) {
    problems.push(`${row.kind} ${row.target}: FPSR ${metrics.fpsr.toFixed(3)} > target ${targets.fpsr}`)
  }
  return problems
}

function overallRow(run: SemanticCorpusRun): CorpusCoverageRow {
  const fpsr = run.metrics.fpsr.value
  const der = run.metrics.der.value
  return {
    kind: "overall",
    target: "overall",
    cases: run.cases,
    cleanCases: run.cleanCases,
    defectCases: run.defectCases,
    status: run.cases === 0 ? "unchecked" : "covered",
    reason: run.cases === 0 ? "no corpus case" : "",
    metrics: {
      precision: fpsr === null ? null : 1 - fpsr,
      recall: der === null ? null : 1 - der,
      fpsr,
      der,
      adr: run.metrics.adr.value,
    },
  }
}

function baselineScope(row: CorpusCoverageRow): QualityBaselineScope {
  return {
    kind: row.kind as BaselineScopeKind,
    target: row.target,
    cases: row.cases,
    cleanCases: row.cleanCases,
    defectCases: row.defectCases,
    precision: row.metrics?.precision ?? null,
    recall: row.metrics?.recall ?? null,
    fpsr: row.metrics?.fpsr ?? null,
  }
}

/** The record persisted after a gate run; identical measurements are identical. */
export function createQualityRecord(gate: {
  targets: QualityTargets
  overall: CorpusCoverageRow
  domains: readonly CorpusCoverageRow[]
  packs: readonly CorpusCoverageRow[]
  profiles: readonly CorpusCoverageRow[]
  gaps: readonly string[]
}): QualityBaselineRecord {
  const payload: Omit<QualityBaselineRecord, "id"> = {
    targets: gate.targets,
    overall: baselineScope(gate.overall),
    scopes: [...gate.domains, ...gate.packs, ...gate.profiles]
      .map(baselineScope)
      .sort((left, right) => left.kind.localeCompare(right.kind) || left.target.localeCompare(right.target)),
    gaps: [...gate.gaps].sort(),
  }
  return { id: qualityBaselineId(payload), ...payload }
}

function regressionLabel(regression: QualityRegression): string {
  const format = (value: number | null): string => (value === null ? "n/a" : value.toFixed(3))
  return `${regression.kind} ${regression.target}: ${regression.metric} ${format(regression.current)} worse than baseline ${format(regression.baseline)}`
}

/**
 * Evaluate the release verdict. Pure: the caller reads the history and writes
 * the next record; this function never touches the filesystem or a clock.
 */
export function evaluateReleaseQualityGate(input: ReleaseGateInput): ReleaseQualityGate {
  const targets = input.targets ?? DEFAULT_QUALITY_TARGETS
  const profiles = buildProfileCoverage({
    run: input.run,
    stackCorpus: input.stackCorpus,
    ...(input.artifacts ? { artifacts: input.artifacts } : {}),
  })
  const coverage = buildCorpusCoverage({
    run: input.run,
    stackCorpus: input.stackCorpus,
    profiles: profiles.rows,
  })
  const overall = overallRow(input.run)
  const history = input.history ?? []
  const record = createQualityRecord({
    targets,
    overall,
    domains: coverage.domains,
    packs: coverage.stacks,
    profiles: coverage.profiles,
    gaps: coverage.gaps,
  })
  const previous = history[history.length - 1]
  const trend = { ...compareQualityBaseline(record, previous), recorded: false }

  const blocking: string[] = []
  if (!input.run.ok) blocking.push("overall: the verifier is not sound on this corpus run")
  if (input.run.falseConfirmations > 0) {
    blocking.push(`overall: ${input.run.falseConfirmations} false confirmation(s)`)
  }
  if (input.run.cleanConfirmations > 0) {
    blocking.push(`overall: ${input.run.cleanConfirmations} confirmation(s) on clean cases`)
  }
  blocking.push(...targetViolations(overall, targets))
  for (const row of [...coverage.domains, ...coverage.stacks, ...coverage.profiles]) {
    if (row.status !== "covered") continue
    blocking.push(...targetViolations(row, targets))
  }

  const confirmed = input.confirmedFindings ?? []
  const violations = evidenceViolations(confirmed)
  const checked = confirmed.filter((finding) => finding.confidence === "confirmed").length
  for (const violation of violations) {
    blocking.push(
      `evidence invariant: ${violation.ruleId} at ${violation.path}:${violation.line} (${violation.problems.join(", ")})`,
    )
  }

  for (const regression of trend.regressions) blocking.push(`regression: ${regressionLabel(regression)}`)
  for (const regression of trend.coverageRegressions) {
    blocking.push(`coverage regression: ${regression}`)
  }
  if (input.baselineError) blocking.push(`trend: ${input.baselineError}`)

  const gaps = [...coverage.gaps]
  const skipped = [...profiles.skipped]
  const status: ReleaseGateStatus =
    blocking.length > 0 ? "fail" : gaps.length > 0 ? "incomplete" : "pass"

  return {
    ok: status === "pass",
    status,
    targets,
    overall,
    domains: coverage.domains,
    packs: coverage.stacks,
    profiles: coverage.profiles,
    coverage,
    blocking,
    gaps,
    skipped,
    gates: profiles.gates,
    evidence: { checked, violations },
    trend,
  }
}

function percent(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`
}

function rowLine(row: CorpusCoverageRow): string {
  const metrics = row.metrics
  const measured = metrics
    ? `precision ${percent(metrics.precision)}, recall ${percent(metrics.recall)}, FPSR ${percent(metrics.fpsr)}`
    : "not measured"
  const status = row.status === "covered" ? "" : ` — UNCHECKED: ${row.reason}`
  return `  ${row.target} — ${row.cases} case(s): ${measured}${status}`
}

/** Text report for the CLI and the release log. */
export function renderReleaseQualityGate(gate: ReleaseQualityGate): string {
  const lines = [
    `audit quality gate: ${gate.status.toUpperCase()} (precision ≥ ${gate.targets.precision}, recall ≥ ${gate.targets.recall}, FPSR ≤ ${gate.targets.fpsr})`,
    "",
    `overall: ${gate.overall.cases} case(s) — precision ${percent(gate.overall.metrics?.precision ?? null)}, recall ${percent(gate.overall.metrics?.recall ?? null)}, FPSR ${percent(gate.overall.metrics?.fpsr ?? null)}`,
    `coverage: ${gate.domains.filter((row) => row.status === "covered").length}/${gate.domains.length} domain(s), ${gate.packs.filter((row) => row.status === "covered").length}/${gate.packs.length} pack(s), ${gate.profiles.filter((row) => row.status === "covered").length}/${gate.profiles.length} profile row(s)`,
    `trend: previous ${gate.trend.previousId ?? "none"}, current ${gate.trend.currentId}${gate.trend.recorded ? " (recorded)" : ""}`,
    `trend scopes without a previous run: ${gate.trend.newScopes.length} (unchecked, not "improved")`,
    `evidence invariant: ${gate.evidence.checked} confirmed finding(s), ${gate.evidence.violations.length} violation(s)`,
    "",
    "domains:",
  ]
  for (const row of gate.domains) lines.push(rowLine(row))
  lines.push("stacks:")
  for (const row of gate.packs) lines.push(rowLine(row))
  lines.push("profiles:")
  for (const row of gate.profiles) lines.push(rowLine(row))
  lines.push("native gates:")
  for (const row of gate.gates) {
    lines.push(
      `  ${row.profile} — ${row.declared} declared: ${row.run} run, ${row.failed} failed, ${row.notRun} not run`,
    )
  }
  if (gate.skipped.length > 0) {
    lines.push("", "skipped measurements:")
    for (const entry of gate.skipped) lines.push(`  - ${entry}`)
  }
  if (gate.gaps.length > 0) {
    lines.push("", "unchecked scopes (never a pass):")
    for (const gap of gate.gaps) lines.push(`  - ${gap}`)
  }
  if (gate.blocking.length > 0) {
    lines.push("", "release blocked:")
    for (const problem of gate.blocking) lines.push(`  - ${problem}`)
  }
  return lines.join("\n")
}

/** Machine-readable payload for CI. */
export function toReleaseQualityGateJson(gate: ReleaseQualityGate): Record<string, unknown> {
  return {
    ok: gate.ok,
    status: gate.status,
    targets: gate.targets,
    overall: gate.overall,
    domains: gate.domains,
    packs: gate.packs,
    profiles: gate.profiles,
    gaps: gate.gaps,
    unchecked: gate.gaps,
    coverage: {
      gaps: gate.gaps,
      unimplementedPacks: gate.coverage.unimplementedPacks,
    },
    blocking: gate.blocking,
    skipped: gate.skipped,
    gates: gate.gates,
    evidence: gate.evidence,
    trend: gate.trend,
  }
}

/** Keep the gap label helper available to report renderers. */
export { coverageGapLabel }
