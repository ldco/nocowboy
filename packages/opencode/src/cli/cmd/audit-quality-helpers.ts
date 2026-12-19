import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { AuditIO, QualityGateArgs } from "./audit-types"
import { errorText, resolvePath } from "./audit-cli-support"
import {
  DEFAULT_QUALITY_TARGETS,
  createFileQualityBaselineStore,
  createQualityRecord,
  evaluateReleaseQualityGate,
  parseQualityTargets,
  recordQualityBaseline,
} from "@/nocowboy/audit/quality-gate"
import { runSemanticCorpus } from "@/nocowboy/audit/semantic/corpus"
import { SemanticCorpusTrend, createFileSemanticTrendStore, semanticTrendPath } from "@/nocowboy/audit/semantic/corpus/trend"
import type { MetricsReport } from "@/nocowboy/audit/metrics/types"
import { buildReportCoverage } from "@/nocowboy/audit/workflow"
import { toSarif } from "@/nocowboy/audit/report"

type QualityStore = ReturnType<typeof createFileQualityBaselineStore>
type QualityEvaluated = ReturnType<typeof evaluateReleaseQualityGate>
type SemanticRun = Awaited<ReturnType<typeof runSemanticCorpus>>

export function resolveQualityTargets(root: string, args: QualityGateArgs, io: AuditIO) {
  const targetsPath = args.targets
    ? resolvePath(root, args.targets)
    : existsSync(join(root, ".nocowboy", "audit-quality.json"))
      ? join(root, ".nocowboy", "audit-quality.json")
      : undefined
  if (!targetsPath) return { ok: true as const, targets: DEFAULT_QUALITY_TARGETS }
  try {
    return { ok: true as const, targets: parseQualityTargets(JSON.parse(readFileSync(targetsPath, "utf-8"))) }
  } catch (error) {
    io.err(`audit quality-gate: cannot read targets: ${errorText(error)}`)
    return { ok: false as const, code: 1 }
  }
}

export function loadQualityHistory(store: QualityStore) {
  try {
    return { history: store.load() }
  } catch (error) {
    return {
      history: [] as ReturnType<QualityStore["load"]>,
      baselineError: `stored trend is unreadable: ${errorText(error)}`,
    }
  }
}

export function recordQualityResult(input: {
  root: string
  args: QualityGateArgs
  store: QualityStore
  evaluated: QualityEvaluated
  report: SemanticRun
  io: AuditIO
}) {
  const { root, args, store, evaluated, report, io } = input
  if (args.gate === false) return { ok: true as const, result: evaluated }
  const accepted = evaluated.status === "pass"
  try {
    if (accepted) recordQualityBaseline(store, createQualityRecord(evaluated))
    new SemanticCorpusTrend(createFileSemanticTrendStore(semanticTrendPath(root))).record(report)
    const result = accepted ? { ...evaluated, trend: { ...evaluated.trend, recorded: true } } : evaluated
    return { ok: true as const, result }
  } catch (error) {
    io.err(`audit quality-gate: cannot record the trend: ${errorText(error)}`)
    return { ok: false as const, code: 1 }
  }
}

export function outputReportJson(
  coverage: ReturnType<typeof buildReportCoverage>,
  metrics: MetricsReport | undefined,
  io: AuditIO,
) {
  const sarif = toSarif(coverage.findings)
  const run = sarif.runs[0]
  if (metrics && run) run.properties = { auditMetrics: metrics }
  io.out(JSON.stringify(sarif, null, 2))
}
