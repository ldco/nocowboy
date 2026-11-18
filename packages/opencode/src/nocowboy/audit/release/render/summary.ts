// Report header, market summary and the run summary block.

import { renderMarketSections } from "../../market-report"
import { renderNoCowboySummary } from "../../stacks/profiles/nocowboy"
import { renderDepsSection } from "../../deps/report"
import { renderAuditProof } from "../../sandbox/proof"
import { layerLabel, reportTitle } from "./labels"
import { renderAgentSection } from "./sections"
import { renderQualityGateSection } from "./quality-gate"
import type { AuditReportData } from "../types/data"

export function headerSection(data: AuditReportData): string[] {
  const lines: string[] = []
  lines.push(reportTitle(data))
  lines.push("")
  lines.push(`- **Version:** \`${data.version}\``)
  lines.push(`- **Generated:** ${data.date}`)
  lines.push(`- **Layer:** ${layerLabel(data)}`)
  lines.push(`- **Mode:** \`${data.mode}\``)
  lines.push(`- **Report:** \`${data.variant}\``)
  lines.push(`- **Reference baseline:** ${data.baselineRef ? `\`${data.baselineRef}\`` : "working tree"}`)
  lines.push(`- **Reproduce:** \`${data.command}\``)
  lines.push("")
  return lines
}
export function marketSection(data: AuditReportData): string[] {
  const lines: string[] = []
  if (data.market) {
    const baseline = new Set(data.baselineIds ?? [])
    const trend: Record<string, "new" | "known"> = {}
    for (const finding of data.confirmed.concat(data.hypothesis)) {
      trend[finding.id] = baseline.has(finding.id) ? "known" : "new"
    }
    lines.push(
      ...renderMarketSections({
        summary: data.market,
        confirmed: data.confirmed,
        hypothesis: data.hypothesis,
        trend,
        ...(data.agent?.model ? { model: data.agent.model } : {}),
      }),
    )
  }
  return lines
}
export function runSummarySection(data: AuditReportData): string[] {
  const lines: string[] = []
  lines.push("## Run summary")
  lines.push("")
  const confirmedShare = data.findings === 0 ? 0 : (data.confirmed.length / data.findings) * 100
  lines.push(
    `- Findings: **${data.findings}** (confirmed ${data.confirmed.length}, hypothesis ${data.hypothesis.length}, confirmed share ${confirmedShare.toFixed(1)}%)`,
  )
  lines.push(
    data.market
      ? `- Unchecked domains: **${data.market.counts.domainsUnchecked}** of ${data.market.domains.length}; unchecked zones: **${data.unchecked.length}**`
      : `- Unchecked zones: **${data.unchecked.length}**`,
  )
  if (data.graph) {
    lines.push(
      `- Graph: ${data.graph.files} source file(s), ${data.graph.structuredFiles} with structured AST, ${data.graph.findings} finding(s)`,
    )
    lines.push(
      `- Self re-exports: **${data.graph.selfReexports.statements}** statement(s) in ${data.graph.selfReexports.files.length} file(s) — namespace convention, non-blocking coverage`,
    )
  }
  if (data.nocowboy) lines.push(`- ${renderNoCowboySummary(data.nocowboy)}`)
  if (data.agent) {
    lines.push(
      `- Agent findings: **${data.agent.findings}**; model: ${data.agent.model ? `\`${data.agent.model}\`` : "not reported"}`,
    )
  }
  lines.push("")
  lines.push(...renderQualityGateSection(data.qualityGate))
  lines.push(...renderAgentSection(data))
  if (data.deps) {
    lines.push(renderDepsSection(data.deps))
    lines.push("")
  }
  if (data.sandbox) {
    lines.push(renderAuditProof(data.sandbox))
    lines.push("")
  }
  return lines
}
