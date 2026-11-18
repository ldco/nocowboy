// Adversarial verification, cost measures and the reproduce command.

import { markdownCell, renderMarkdownTable } from "../../markdown"
import type { AuditReportData } from "../types/data"

export function adversarialSection(data: AuditReportData): string[] {
  const lines: string[] = []
  lines.push("## Adversarial verification")
  lines.push("")
  const adversarial = data.adversarial
  // Coverage is always stated: a confirmed finding with no independent verdict
  // is a release risk, and "not run" alone would hide how large the gap is.
  lines.push(`- Confirmed findings: ${adversarial.confirmedFindings}`)
  lines.push(`- Confirmed findings with a verdict: ${adversarial.attested}`)
  lines.push(`- Confirmed findings without a verdict: ${adversarial.unattested}`)
  lines.push(
    `- Classification: confirmed **${adversarial.classification.confirmed.length}**, hypothesis **${adversarial.classification.hypothesis.length}**, unchecked **${adversarial.classification.unchecked.length}**`,
  )
  if (adversarial.supplied) {
    lines.push(
      `- Attested findings: ${adversarial.findings} (confirmed ${adversarial.confirmed}, rejected ${adversarial.rejected}, unverified ${adversarial.unverified})`,
    )
    lines.push(
      `- Precision: ${adversarial.precision === null ? "n/a (no decided findings)" : adversarial.precision.toFixed(2)}`,
    )
    lines.push(`- ${adversarial.note}`)
    for (const rejected of adversarial.rejectedFindings) {
      lines.push(`- Rejected \`${rejected.id}\` ${rejected.path}:${rejected.line} — ${markdownCell(rejected.reason)}`)
    }
  } else {
    lines.push(`- ${adversarial.note}`)
  }
  if (adversarial.missing.length > 0) {
    lines.push("")
    lines.push(`Confirmed findings with no verdict (${adversarial.missing.length}):`)
    for (const entry of adversarial.missing.slice(0, 60)) {
      lines.push(`- \`${entry.path}:${entry.line}\` **${entry.ruleId}** — \`${entry.id}\``)
    }
    if (adversarial.missing.length > 60) {
      lines.push(`- … ${adversarial.missing.length - 60} more confirmed finding(s) without a verdict`)
    }
  }
  lines.push("")
  return lines
}
export function costSection(data: AuditReportData): string[] {
  const lines: string[] = []
  lines.push("## Cost and latency")
  lines.push("")
  const costRows: string[][] = [["source files in scope", String(data.cost.targets)]]
  if (data.cost.graphFiles !== undefined) costRows.push(["graph files", String(data.cost.graphFiles)])
  if (data.cost.structuredFiles !== undefined) {
    costRows.push(["files with structured AST", String(data.cost.structuredFiles)])
  }
  costRows.push(
    ["detector families", String(data.cost.detectorFamilies)],
    ["baseline entries compared", String(data.cost.baselineEntries)],
    ["clean-corpus cases", String(data.cost.precisionCases)],
    ["findings", String(data.cost.findings)],
    ["agent cells", String(data.cost.agentCells)],
    ["agent spend (USD)", data.cost.agentCostUsd.toFixed(4)],
    ["cache hits", String(data.cost.cacheHits)],
    ...(data.cost.agentTokens !== undefined ? [["agent tokens", String(data.cost.agentTokens)]] : []),
  )
  lines.push(...renderMarkdownTable(["measure", "value"], costRows, ["left", "right"]))
  lines.push("")
  lines.push(
    "Measured wall-clock latency is deliberately not rendered: it differs between identical runs and would break the byte-for-byte guarantee. The runner's own log carries the timings.",
  )
  lines.push("")
  return lines
}
export function reproductionSection(data: AuditReportData): string[] {
  const lines: string[] = []
  lines.push("## Reproduction")
  lines.push("")
  lines.push("```sh")
  lines.push(data.command)
  lines.push("```")
  lines.push("")
  lines.push(
    "The report is deterministic for the same version and `--date` over the same tree: it reads no clock, no locale and no local seen-state, and it records no HEAD, so the bytes do not change merely because the artifact itself was committed.",
  )
  lines.push("Provenance comes from git history: the artifact is committed alongside the tree it describes.")
  lines.push("")
  return lines
}
