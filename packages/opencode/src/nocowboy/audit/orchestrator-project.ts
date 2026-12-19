/**
 * Project-domain result formatting: usage accounting and the one-line summary.
 *
 * Kept separate from the orchestrator so the domain `run` method stays a small
 * error/budget/cancel classifier.
 */

import type { FullAuditReportResult } from "./full-report"

export function projectRunUsage(result: FullAuditReportResult): {
  usage: { tokens: number; costUsd: number }
  llmCalls: number
} {
  const agent = result.agent
  return {
    usage: { tokens: agent?.tokens ?? 0, costUsd: agent?.costUsd ?? 0 },
    llmCalls: agent?.calls ?? 0,
  }
}

export function projectRunSummary(result: FullAuditReportResult): string[] {
  const verdict = result.exitCode === 0 ? "PASS" : result.exitCode === 2 ? "INCOMPLETE" : "FAIL"
  const summary = [
    `project: ${verdict}`,
    `findings: ${result.findings} (confirmed ${result.confirmed}, hypothesis ${result.hypothesis}, unchecked ${result.unchecked})`,
  ]
  if (result.agent) {
    summary.push(
      `agent: ${result.agent.checked} cell(s) checked, ${result.agent.unchecked} unchecked, ${result.agent.findings} finding(s)${result.agent.model ? `, model ${result.agent.model}` : ""}`,
    )
  } else {
    summary.push("agent: not run — scan findings only")
  }
  return summary
}
