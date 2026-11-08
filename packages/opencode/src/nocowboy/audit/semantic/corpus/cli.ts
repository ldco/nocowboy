/**
 * `nocowboy audit semantic-corpus` — the one-command corpus run.
 *
 * It runs the deterministic reference agent and verifier (no model, no
 * network), prints the FPSR/DER/ADR metrics with the per-domain promotion
 * verdict, and persists the trend under `.nocowboy/audit/semantic-corpus.json`.
 * `--gate` turns the run into the CI regression gate: a metric worse than the
 * previous record, a false confirmation or an unchecked zone exits 1.
 */

import { join } from "node:path"
import { evaluatePromotion, type SemanticTrendComparison } from "./metrics"
import { renderSemanticCorpusText, toSemanticCorpusJson } from "./render"
import { runSemanticCorpus } from "./run"
import {
  SemanticCorpusTrend,
  createFileSemanticTrendStore,
  semanticTrendPath,
} from "./trend"

export interface SemanticCorpusCommandIO {
  out: (text: string) => void
  err: (text: string) => void
}

export interface SemanticCorpusCommandArgs {
  /** Project root; the trend defaults to `<root>/.nocowboy/audit/semantic-corpus.json`. */
  root?: string
  /** Print JSON instead of the text report. */
  json?: boolean
  /** Override the trend artifact path (absolute, or relative to `root`). */
  trend?: string
  /** Persist the run; defaults to true. `--no-persist` only measures. */
  persist?: boolean
  /** Exit 1 on metric regression, a false confirmation or an unchecked zone. */
  gate?: boolean
}

function resolveTrendPath(root: string, path: string | undefined): string {
  if (!path) return semanticTrendPath(root)
  return path.startsWith("/") ? path : join(root, path)
}

export async function runSemanticCorpusCommand(
  args: SemanticCorpusCommandArgs = {},
  io: SemanticCorpusCommandIO,
): Promise<number> {
  const root = args.root ?? process.cwd()
  const report = await runSemanticCorpus()
  const decisions = evaluatePromotion(report)
  let comparison: SemanticTrendComparison | undefined
  let trendPath: string | undefined
  if (args.persist !== false) {
    trendPath = resolveTrendPath(root, args.trend)
    const trend = new SemanticCorpusTrend(createFileSemanticTrendStore(trendPath))
    comparison = trend.record(report).comparison
  }

  io.out(
    args.json
      ? JSON.stringify(toSemanticCorpusJson(report, { ...(comparison ? { comparison } : {}), decisions }), null, 2)
      : renderSemanticCorpusText(report, { ...(comparison ? { comparison } : {}), decisions }),
  )

  if (args.gate !== true) return 0
  const problems: string[] = []
  if (!report.ok) problems.push("the corpus is not sound")
  if (report.falseConfirmations > 0) problems.push(`${report.falseConfirmations} false confirmation(s)`)
  if (!report.allChecked) problems.push("at least one corpus case was unchecked")
  if (comparison?.regressed) problems.push(`metrics regressed: ${comparison.degraded.join(", ")}`)
  if (problems.length === 0) return 0
  io.err(
    `audit semantic-corpus: gate failed: ${problems.join("; ")}` +
      (trendPath ? ` (trend: ${trendPath})` : ""),
  )
  return 1
}
