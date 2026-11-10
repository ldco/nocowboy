/**
 * Performance audit domain.
 *
 * The domain answers one question honestly: is this repository's measured
 * performance inside its declared budgets, and did it regress against the last
 * accepted run? Everything else is stated as `unchecked` with the artifact it
 * would need.
 *
 * Three inputs, no fourth:
 *
 *   1. measurement artifacts in the tree (see `artifacts.ts`) — every number
 *      comes from one of them, never from a guess;
 *   2. declaration-proven source defects in HTML/CSS (see `static.ts`);
 *   3. findings another domain already produced — N+1 and missing indexes are
 *      database rules, so the performance section reuses them instead of
 *      re-deriving the same defect under a second rule id.
 *
 * Coverage is the point of the design. A family with no artifact is
 * `unchecked`, a family with a partial artifact is `unchecked` and names the
 * missing metric, and only a fully measured family is `checked`. A budget
 * breach is reported with the absolute overage and the percentage of the
 * budget; a regression with the absolute delta and the percentage of the
 * baseline.
 *
 * Only the `frontend.assets` row is fully static; every measurement row is
 * environment-dependent, and the static rules are `hypothesis`. Nothing here is
 * registered as blocking: a gate on a lab measurement would fail for reasons
 * outside the diff.
 */

import { readFileSync } from "node:fs"
import { join } from "node:path"
import { createFinding, dedupeFindings, severityRank, type AuditFinding } from "../finding"
import { loadContractTree } from "../contract/files"
import { renderFindingDetail } from "../report"
import { baseName, extensionOf, normalizePath, type SourceFile } from "../contract/domain/source"
import type { CoverageEntry, DomainRuleDescriptor, UnsupportedSignal } from "../contract/domain/types"
import { isPerfArtifactCandidate, readPerfArtifacts, type PerfArtifactRead } from "./artifacts"
import {
  budgetFindings,
  evaluatePerfBudgets,
  evaluatePerfTrend,
  formatMetricValue,
  formatPercent,
  resolvePerfBudgets,
  trendFindings,
  unbudgetedMeasurements,
} from "./budgets"
import { scanPerformanceSources } from "./static"
import {
  PERF_COVERAGE_ROWS,
  PERF_DEFAULT_PATHS,
  PERF_LANGUAGE,
  PERF_MANUAL_CONTROLS,
  PERF_RULE_IDS,
  PERF_RULE_VERSION,
  perfMetric,
  type PerfAuditResult,
  type PerfBudgetOutcome,
  type PerfCoverageRow,
  type PerfDatabaseArtifact,
  type PerfMeasurement,
  type PerfTrendOutcome,
} from "./types"

export {
  PERF_COVERAGE_ROWS,
  PERF_DEFAULT_PATHS,
  PERF_MANUAL_CONTROLS,
  PERF_METRICS,
  PERF_METRIC_LIST,
  PERF_RULE_IDS,
  type PerfAuditResult,
  type PerfBudgetOutcome,
  type PerfCoverageRow,
  type PerfMeasurement,
  type PerfTrendOutcome,
} from "./types"
export { createPerfBaseline, formatPerfBaseline } from "./budgets"
export {
  databaseMetrics,
  parsePerfBaselineValue,
  parsePerfBudgetsValue,
  parsePerfDatabaseValue,
  parsePerfReportValue,
  readPerfArtifacts,
} from "./artifacts"

function rule(language: string, id: string, scope: string): DomainRuleDescriptor {
  return {
    language,
    id,
    version: PERF_RULE_VERSION,
    scope,
    detector: "deterministic",
    autofixable: false,
  }
}

/**
 * Registry catalog for the performance domain; appended to `CORE_RULES`.
 * None is `blockingEligible`: a measurement depends on the machine, and the
 * static rules prove a declaration, not the runtime effect.
 */
export const PERF_RULES: readonly DomainRuleDescriptor[] = [
  rule(PERF_LANGUAGE, PERF_RULE_IDS.budgetExceeded, "measured metric above its declared or published budget"),
  rule(PERF_LANGUAGE, PERF_RULE_IDS.regression, "measured metric moved against its direction beyond the baseline tolerance"),
  rule(PERF_LANGUAGE, PERF_RULE_IDS.slowQuery, "database statistics artifact: query whose mean time crossed the exporter threshold"),
  rule(PERF_LANGUAGE, PERF_RULE_IDS.sequentialScan, "database statistics artifact: table whose sequential scans crossed the exporter threshold"),
  rule(PERF_LANGUAGE, PERF_RULE_IDS.tableLock, "database statistics artifact: table whose lock waits crossed the exporter threshold"),
  rule("html", PERF_RULE_IDS.imgWithoutDimensions, "img element without intrinsic width/height and without an aspect ratio"),
  rule("html", PERF_RULE_IDS.renderBlockingScript, "classic script in <head> without async, defer or type=module"),
  rule("css", PERF_RULE_IDS.fontDisplayMissing, "@font-face block without font-display"),
]

/** Rule ids whose findings are reused from the database domain, not re-derived here. */
const REUSED_RULE_IDS: readonly string[] = PERF_COVERAGE_ROWS.flatMap((row) =>
  row.reusedRule === undefined ? [] : [row.reusedRule],
)

const EXTRA_EXTENSIONS: readonly string[] = ["html", "htm", "css"]

/** Markup, stylesheets and artifact candidates: the files this domain inspects. */
function consideredFiles(files: readonly SourceFile[]): SourceFile[] {
  return files.filter((file) => {
    const extension = extensionOf(file.path)
    if (extension === "html" || extension === "htm" || extension === "css") return true
    return extension === "json" && isPerfArtifactCandidate(file.path)
  })
}

const RENDER_CONFIG = /^(?:next|nuxt|svelte|remix|astro)\.config\.(?:m?[jt]s|json)$/i
const BUILD_CONFIG = /^(?:vite|webpack|rollup|esbuild|rspack)\.config\.(?:m?[jt]s|json)$/i

function clip(text: string, limit = 140): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat
}

/** Findings a database statistics artifact already proves with a named row. */
function databaseFindings(databases: readonly PerfDatabaseArtifact[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const database of databases) {
    const threshold =
      database.slowQueryThresholdMs === undefined
        ? "the exporter's slow-query threshold"
        : `${formatMetricValue(database.slowQueryThresholdMs, "ms")} (exporter threshold)`
    for (const query of database.slowQueries ?? []) {
      const calls = query.calls === undefined ? "calls unknown" : `${query.calls} call(s)`
      const rows = query.rows === undefined ? "rows unknown" : `${query.rows} row(s)`
      findings.push(
        createFinding(
          findingBase(
            PERF_RULE_IDS.slowQuery,
            database.path,
            query.query,
            [
              `${database.path} — ${formatMetricValue(query.meanTimeMs, "ms")} mean, ${calls}, ${rows}`,
              `threshold: ${threshold}`,
              `query: ${clip(query.query)}`,
            ],
            `re-export the database statistics (${database.path}) and inspect the query plan for ${clip(query.query, 60)}`,
            `slow query: ${formatMetricValue(query.meanTimeMs, "ms")} mean over ${calls} (${rows})`,
          ),
        ),
      )
    }
    for (const table of database.tables ?? []) {
      const size = table.sizeMb === undefined ? "" : `, ${formatMetricValue(table.sizeMb, "mb")}`
      if (table.seqScans !== undefined && table.seqScans > 0) {
        findings.push(
          createFinding(
            findingBase(
              PERF_RULE_IDS.sequentialScan,
              database.path,
              `table:${table.name}`,
              [
                `${database.path} — table "${table.name}": ${table.seqScans} sequential scan(s)${size}`,
                "the exporter reports this table above its sequential-scan threshold",
                `table: ${table.name}`,
              ],
              `re-export the database statistics (${database.path}) and check the query plan that scans "${table.name}"`,
              `table "${table.name}" had ${table.seqScans} sequential scan(s)${size}: a full scan may be missing an index`,
            ),
          ),
        )
      }
      if (table.locks !== undefined && table.locks > 0) {
        findings.push(
          createFinding(
            findingBase(
              PERF_RULE_IDS.tableLock,
              database.path,
              `lock:${table.name}`,
              [
                `${database.path} — table "${table.name}": ${table.locks} lock wait(s)${size}`,
                "the exporter reports this table above its lock-wait threshold",
                `table: ${table.name}`,
              ],
              `re-export the database statistics (${database.path}) and inspect the transactions holding locks on "${table.name}"`,
              `table "${table.name}" had ${table.locks} lock wait(s)${size}`,
            ),
          ),
        )
      }
    }
  }
  return findings
}

function findingBase(
  ruleId: string,
  path: string,
  symbol: string,
  evidence: string[],
  repro: string,
  message: string,
): Omit<AuditFinding, "id"> & { symbol: string } {
  return {
    language: PERF_LANGUAGE,
    ruleId,
    ruleVersion: PERF_RULE_VERSION,
    severity: "warning",
    confidence: "confirmed",
    detector: "deterministic",
    path: normalizePath(path),
    line: 1,
    symbol,
    evidence,
    repro,
    message,
  }
}

interface PerfAnalyzeOptions {
  /**
   * Findings another domain already produced. `undefined` means "not supplied"
   * (the N+1 and index rows are unchecked); an empty array means "supplied and
   * clean", which is a checked row with zero findings.
   */
  related?: readonly AuditFinding[]
}

interface RowCounts {
  exceeded: Map<string, number>
  regressed: Map<string, number>
  artifact: Map<string, number>
}

function countRows(
  budgets: readonly PerfBudgetOutcome[],
  trend: readonly PerfTrendOutcome[],
  artifactFindings: readonly AuditFinding[],
): RowCounts {
  const exceeded = new Map<string, number>()
  const regressed = new Map<string, number>()
  const artifact = new Map<string, number>()
  for (const outcome of budgets) {
    if (outcome.status === "exceeded") exceeded.set(outcome.metric, (exceeded.get(outcome.metric) ?? 0) + 1)
  }
  for (const outcome of trend) {
    if (outcome.status === "regressed") regressed.set(outcome.metric, (regressed.get(outcome.metric) ?? 0) + 1)
  }
  const metricOfRule: Record<string, string> = {
    [PERF_RULE_IDS.slowQuery]: "db.slowQueries",
    [PERF_RULE_IDS.sequentialScan]: "db.seqScans",
    [PERF_RULE_IDS.tableLock]: "db.locks",
  }
  for (const finding of artifactFindings) {
    const metric = metricOfRule[finding.ruleId]
    if (!metric) continue
    artifact.set(metric, (artifact.get(metric) ?? 0) + 1)
  }
  return { exceeded, regressed, artifact }
}

function metricRow(
  row: PerfCoverageRow,
  measurements: readonly PerfMeasurement[],
  counts: RowCounts,
): CoverageEntry {
  const measured = row.metrics.filter((metric) => measurements.some((entry) => entry.metric === metric))
  const missing = row.metrics.filter((metric) => !measured.includes(metric))
  const findings =
    row.metrics.reduce((sum, metric) => sum + (counts.exceeded.get(metric) ?? 0) + (counts.regressed.get(metric) ?? 0) + (counts.artifact.get(metric) ?? 0), 0)
  if (measured.length === 0) {
    return { id: row.id, title: row.title, status: "unchecked", files: 0, findings: 0, reason: row.needs }
  }
  const paths = new Set(
    measurements.filter((entry) => row.metrics.includes(entry.metric)).map((entry) => entry.path),
  )
  if (missing.length > 0) {
    return {
      id: row.id,
      title: row.title,
      status: "unchecked",
      files: paths.size,
      findings,
      reason: `partially measured (${measured.join(", ")}); missing ${missing.join(", ")}`,
    }
  }
  return { id: row.id, title: row.title, status: "checked", files: paths.size, findings }
}

function buildCoverage(input: {
  files: number
  rows: readonly PerfCoverageRow[]
  read: PerfArtifactRead
  budgets: readonly PerfBudgetOutcome[]
  unbudgeted: readonly PerfMeasurement[]
  trend: readonly PerfTrendOutcome[]
  trendMissing: readonly string[]
  artifactFindings: readonly AuditFinding[]
  staticFindings: readonly AuditFinding[]
  htmlFiles: number
  cssFiles: number
  related: readonly AuditFinding[] | undefined
  budgetArtifacts: number
  unsupported: readonly UnsupportedSignal[]
}): { entries: CoverageEntry[]; unsupported: UnsupportedSignal[]; files: number } {
  const counts = countRows(input.budgets, input.trend, input.artifactFindings)
  const entries: CoverageEntry[] = []
  for (const row of input.rows) {
    switch (row.kind) {
      case "metrics":
        entries.push(metricRow(row, input.read.measurements, counts))
        break
      case "static":
        entries.push({
          id: row.id,
          title: row.title,
          status: input.htmlFiles + input.cssFiles > 0 ? "checked" : "empty",
          files: input.htmlFiles + input.cssFiles,
          findings: input.staticFindings.length,
          ...(input.htmlFiles + input.cssFiles > 0 ? {} : { reason: row.needs }),
        })
        break
      case "reused": {
        const ruleId = row.reusedRule ?? ""
        if (!input.related) {
          entries.push({ id: row.id, title: row.title, status: "unchecked", files: 0, findings: 0, reason: row.needs })
          break
        }
        // A checked row carries no `reason`: the reused rule is named in the
        // result's `reused` list and in the section footer, and the shared
        // CoverageEntry contract reserves `reason` for unchecked/manual rows.
        entries.push({
          id: row.id,
          title: row.title,
          status: "checked",
          files: 0,
          findings: input.related.filter((finding) => finding.ruleId === ruleId).length,
        })
        break
      }
      case "budgets": {
        if (input.read.measurements.length === 0) {
          entries.push({ id: row.id, title: row.title, status: "unchecked", files: 0, findings: 0, reason: row.needs })
          break
        }
        if (input.unbudgeted.length > 0) {
          entries.push({
            id: row.id,
            title: row.title,
            status: "unchecked",
            files: input.budgetArtifacts,
            findings: 0,
            reason: `${input.unbudgeted.length} measured metric(s) have no budget: ${input.unbudgeted.map((entry) => entry.metric).join(", ")}`,
          })
          break
        }
        entries.push({ id: row.id, title: row.title, status: "checked", files: input.budgetArtifacts, findings: 0 })
        break
      }
      case "trend": {
        if (!input.read.baseline) {
          // A trend that was not computed because two artifacts claimed the
          // baseline is named as an ambiguity, not as "no baseline artifact":
          // the reader would otherwise look for a file that is already there.
          const baselines = input.read.artifacts.filter((artifact) => artifact.kind === "baseline")
          const ambiguous = baselines.length > 1
          entries.push({
            id: row.id,
            title: row.title,
            status: "unchecked",
            files: baselines.length,
            findings: 0,
            reason: ambiguous
              ? `more than one baseline artifact (${baselines.map((artifact) => artifact.path).join(", ")}); the trend was not computed`
              : row.needs,
          })
          break
        }
        if (input.trend.length === 0) {
          entries.push({
            id: row.id,
            title: row.title,
            status: "unchecked",
            files: 1,
            findings: 0,
            reason: `the baseline ${input.read.baseline.path} has no metric this run measured`,
          })
          break
        }
        entries.push({
          id: row.id,
          title: row.title,
          status: "checked",
          files: 1,
          findings: input.trend.filter((outcome) => outcome.status === "regressed").length,
          ...(input.trendMissing.length > 0
            ? { reason: `baseline metric(s) not measured this run: ${input.trendMissing.join(", ")}` }
            : {}),
        })
        break
      }
    }
  }
  return { entries, unsupported: [...input.unsupported], files: input.files }
}

/** Detected build/render tooling whose dimension needs a runtime artifact this audit has no adapter for. */
function unsupportedSurfaces(files: readonly SourceFile[], measured: ReadonlySet<string>): UnsupportedSignal[] {
  const render: string[] = []
  const build: string[] = []
  for (const file of files) {
    const base = baseName(normalizePath(file.path))
    if (RENDER_CONFIG.test(base)) render.push(normalizePath(file.path))
    else if (BUILD_CONFIG.test(base)) build.push(normalizePath(file.path))
  }
  const signals: UnsupportedSignal[] = []
  if (render.length > 0 && !measured.has("web.hydrationMs")) {
    signals.push({
      id: "render-mode",
      reason: "SSR/ISR/CSR mode and hydration need a runtime render artifact; none was measured",
      files: render.length,
      examples: render.slice(0, 3),
    })
  }
  if (build.length > 0 && !measured.has("web.bundle.initialKb") && !measured.has("web.bundle.largestChunkKb")) {
    signals.push({
      id: "build-stats",
      reason: "bundle size and code splitting need a build-stats artifact; none was measured",
      files: build.length,
      examples: build.slice(0, 3),
    })
  }
  return signals
}

/** Analyze an in-memory file set. The test and corpus seam. */
export function analyzePerfFiles(files: readonly SourceFile[], options: PerfAnalyzeOptions = {}): PerfAuditResult {
  const all = files.map((file) => ({ path: normalizePath(file.path), source: file.source }))
  const normalized = consideredFiles(all)
  const read = readPerfArtifacts(normalized)
  const statics = scanPerformanceSources(normalized)
  const resolved = resolvePerfBudgets(read.declaredBudgets)
  const budgetOutcomes = evaluatePerfBudgets(read.measurements, resolved)
  const unbudgeted = unbudgetedMeasurements(read.measurements, resolved)
  const evaluation = evaluatePerfTrend(read.measurements, read.baseline, resolved)
  const dbFindings = databaseFindings(read.databases)
  const findings = dedupeFindings([
    ...statics.findings,
    ...dbFindings,
    ...budgetFindings(budgetOutcomes, read.measurements),
    ...(read.baseline ? trendFindings(evaluation.outcomes, read.measurements, read.baseline.path) : []),
  ]).sort(
    (left, right) =>
      severityRank(right.severity) - severityRank(left.severity) ||
      left.path.localeCompare(right.path) ||
      left.line - right.line ||
      left.ruleId.localeCompare(right.ruleId),
  )

  const reused = REUSED_RULE_IDS.map((ruleId) => ({
    ruleId,
    findings: (options.related ?? []).filter((finding) => finding.ruleId === ruleId),
  }))
  const measuredIds = new Set(read.measurements.map((entry) => entry.metric))
  const unsupported = unsupportedSurfaces(all, measuredIds)
  const coverage = buildCoverage({
    files: normalized.length,
    rows: PERF_COVERAGE_ROWS,
    read,
    budgets: budgetOutcomes,
    unbudgeted,
    trend: evaluation.outcomes,
    trendMissing: evaluation.missing,
    artifactFindings: dbFindings,
    staticFindings: statics.findings,
    htmlFiles: statics.htmlFiles,
    cssFiles: statics.cssFiles,
    related: options.related,
    budgetArtifacts: read.declaredBudgets.length,
    unsupported,
  })

  return {
    findings,
    coverage,
    measurements: read.measurements,
    budgets: budgetOutcomes,
    unbudgeted,
    trend: evaluation.outcomes,
    trendMissing: evaluation.missing,
    artifacts: read.artifacts,
    failures: read.failures,
    reused,
    blocking: [],
  }
}

export interface PerfAuditOptions {
  /** Restrict the filesystem walk to these repository-relative paths. */
  files?: readonly string[]
  /** In-memory corpus (tests, conformance); when present `root` is not walked. */
  sources?: readonly SourceFile[]
  /** Findings the database domain already produced (N+1, missing index). */
  related?: readonly AuditFinding[]
}

function domainFiles(root: string, options: PerfAuditOptions): SourceFile[] {
  if (options.sources) return options.sources.map((file) => ({ path: normalizePath(file.path), source: file.source }))
  const filter = options.files ? new Set(options.files.map(normalizePath)) : undefined
  const tree = loadContractTree(root, { extraExtensions: EXTRA_EXTENSIONS })
  const files: SourceFile[] = tree.files
    .filter((file) => !filter || filter.has(file.path))
    .map((file) => ({ path: file.path, source: file.source }))
  // Only candidate artifacts are read: reading every JSON in a monorepo would
  // pay for manifests and lockfiles the domain cannot use, and would let a
  // report written into the tree change the next run.
  for (const path of tree.paths) {
    if (extensionOf(path) !== "json" || !isPerfArtifactCandidate(path)) continue
    if (filter && !filter.has(path)) continue
    try {
      files.push({ path, source: readFileSync(join(root, path), "utf-8") })
    } catch {
      // An unreadable artifact is reported by the reader as a missing metric,
      // not as a crash of the whole domain.
    }
  }
  return files
}

/** Read and analyze the performance domain under `root`. */
export function runPerfAudit(root: string, options: PerfAuditOptions = {}): PerfAuditResult {
  return analyzePerfFiles(domainFiles(root, options), options.related === undefined ? {} : { related: options.related })
}

function rowLine(entry: CoverageEntry): string {
  const detail = entry.reason ? ` (${entry.reason})` : ""
  return `  ${entry.id} [${entry.status}] ${entry.files} file(s), ${entry.findings} finding(s)${detail}`
}

function budgetLines(result: PerfAuditResult): string[] {
  const lines: string[] = []
  if (result.measurements.length === 0) {
    lines.push("budgets: none (no measurement artifact was found)")
    return lines
  }
  lines.push("budgets:")
  if (result.budgets.length === 0) {
    lines.push("  none (no measured metric has a budget)")
  } else {
    for (const outcome of result.budgets) {
      lines.push(
        `  ${outcome.metric} = ${formatMetricValue(outcome.value, outcome.unit)} | budget ${formatMetricValue(outcome.max, outcome.unit)} | ${formatMetricValue(outcome.delta, outcome.unit)} (${formatPercent(outcome.percent)}) | ${outcome.status} | ${outcome.source}`,
      )
    }
  }
  if (result.unbudgeted.length > 0) {
    lines.push("unbudgeted (measured, no budget):")
    for (const entry of result.unbudgeted) {
      const definition = perfMetric(entry.metric)
      const unit = definition?.unit ?? "count"
      lines.push(`  ${entry.metric} = ${formatMetricValue(entry.value, unit)} (${entry.path})`)
    }
  }
  return lines
}

function trendLines(result: PerfAuditResult): string[] {
  const lines: string[] = []
  if (!result.artifacts.some((artifact) => artifact.kind === "baseline")) {
    lines.push(`trend: not computed (no baseline artifact; record one at ${PERF_DEFAULT_PATHS.baseline})`)
    return lines
  }
  lines.push("trend (vs baseline):")
  if (result.trend.length === 0) {
    lines.push("  none (the baseline has no metric this run measured)")
  } else {
    for (const outcome of result.trend) {
      const delta = Math.abs(outcome.delta)
      const sign = outcome.delta < 0 ? "-" : "+"
      lines.push(
        `  ${outcome.metric} = ${formatMetricValue(outcome.current, outcome.unit)} | baseline ${formatMetricValue(outcome.baseline, outcome.unit)} | ${sign}${formatMetricValue(delta, outcome.unit)} (${formatPercent(outcome.percent)}) | tolerance ${outcome.tolerancePercent.toFixed(1)}% | ${outcome.status}`,
      )
    }
  }
  if (result.trendMissing.length > 0) {
    lines.push(`  baseline metric(s) not measured this run: ${result.trendMissing.join(", ")}`)
  }
  return lines
}

/**
 * Render the `## Performance` section.
 *
 * Every measured metric is accounted for three ways — budget, trend, or the
 * explicit `unbudgeted` list — so a reader can never mistake "not measured" for
 * "within budget". Failures, unsupported tooling and manual attestations are
 * named for the same reason.
 */
export function renderPerfSection(result: PerfAuditResult): string[] {
  const lines: string[] = ["## Performance", ""]
  const checked = result.coverage.entries.filter((entry) => entry.status === "checked").length
  const unchecked = result.coverage.entries.filter((entry) => entry.status === "unchecked").length
  const breaches = result.budgets.filter((outcome) => outcome.status === "exceeded").length
  const regressions = result.trend.filter((outcome) => outcome.status === "regressed").length
  lines.push(
    `performance: ${result.measurements.length} metric(s) from ${result.artifacts.length} artifact(s), ${result.budgets.length} budget(s), ${breaches} breach(es), ${regressions} regression(s), ${checked} row(s) checked, ${unchecked} unchecked, ${result.findings.length} finding(s)`,
  )
  lines.push("")
  lines.push(...budgetLines(result))
  lines.push("")
  lines.push(...trendLines(result))
  lines.push("")
  lines.push("coverage:")
  for (const entry of result.coverage.entries) lines.push(rowLine(entry))
  if (result.failures.length > 0) {
    lines.push("")
    lines.push("artifact failures (not trusted, so their metrics stay unchecked):")
    for (const failure of result.failures) lines.push(`  ${failure.path}: ${failure.reason}`)
  }
  if (result.coverage.unsupported.length > 0) {
    lines.push("")
    lines.push("unchecked (detected, no adapter):")
    for (const entry of result.coverage.unsupported) {
      lines.push(`  ${entry.id} (${entry.files} file(s)): ${entry.reason}`)
      if (entry.examples.length > 0) lines.push(`    e.g. ${entry.examples.join(", ")}`)
    }
  }
  lines.push("")
  lines.push("attestation required (manual, not auto-checked):")
  for (const control of PERF_MANUAL_CONTROLS) lines.push(`  ${control.id}: ${control.title}`)
  lines.push("")
  lines.push(`findings (${result.findings.length}):`)
  if (result.findings.length === 0) {
    lines.push("  none")
  } else {
    for (const finding of result.findings) {
      for (const line of renderFindingDetail(finding)) lines.push(`  ${line}`)
    }
  }
  const reused = result.reused.filter((entry) => entry.findings.length > 0)
  lines.push("")
  if (reused.length > 0) {
    lines.push("reused from other domains (reported in their own section):")
    for (const entry of reused) lines.push(`  ${entry.ruleId}: ${entry.findings.length} finding(s)`)
  } else {
    lines.push("reused from other domains: none")
  }
  lines.push("")
  lines.push(
    "blocking: none (measurements are environment-dependent and the static rules are hypothesis; no performance rule gates a merge)",
  )
  return lines
}
