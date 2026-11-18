// The agent, requirement-coverage, routing and review sections.

import { markdownCell, renderMarkdownTable } from "../../markdown"
import { renderPolicySection } from "../../policy/report"
import type { AuditReportData } from "../types/data"

export function renderAgentSection(data: AuditReportData): string[] {
  const lines = ["## Agent audit", ""]
  if (!data.agent) {
    if (data.layer === "completion-audit") {
      lines.push(
        "Not run. This artifact is a 0-LLM `completion-audit`: it verifies the roadmap and aggregates the",
        "`item-review` verdicts already recorded for the run, then runs the deterministic scan. It is not a",
        "code audit and claims no agent coverage. A full code audit is a `project-audit` (`nocowboy audit project-audit`",
        "or the Project audit button).",
        "",
      )
    } else {
      lines.push(
        "Not run. This project-audit artifact contains scan findings only: the agent pass was opted out",
        "(`--no-audit`) or did not run. Do not read it as a code audit; re-run without `--no-audit` to get",
        "agent findings and requirement coverage.",
        "",
      )
    }
    return lines
  }
  const agent = data.agent
  lines.push(`- Model: ${agent.model ? `\`${agent.model}\`` : "not reported by the transport"}`)
  lines.push(`- Cells checked: **${agent.checked}**; unchecked: **${agent.unchecked}**`)
  lines.push(`- Findings: **${agent.findings}**`)
  lines.push(
    `- Spend: $${agent.costUsd.toFixed(4)}${agent.calls !== undefined ? `, ${agent.calls} call(s)` : ""}${agent.tokens !== undefined ? `, ${agent.tokens} token(s)` : ""}`,
  )
  lines.push(`- Cache hits: ${agent.cacheHits} unchanged cell(s) replayed without a model call`)
  if (agent.byDomain.length > 0) {
    lines.push("")
    lines.push(
      ...renderMarkdownTable(
        ["domain", "findings", "confirmed"],
        agent.byDomain.map((row) => [`\`${row.domain}\``, String(row.findings), String(row.confirmed)]),
        ["left", "right", "right"],
      ),
    )
  }
  if (agent.policy) {
    lines.push("")
    lines.push(...renderPolicySection(agent.policy))
  }
  lines.push("")
  return lines
}
export function renderRequirementsSection(data: AuditReportData): string[] {
  if (!data.requirements) return []
  const requirements = data.requirements
  const lines = ["## Requirement coverage", ""]
  lines.push(
    `Requirements: **${requirements.total}** — mapped to audited code **${requirements.mapped}**, scan-only (docs/config) **${requirements.scan}**, unchecked **${requirements.unchecked}**.`,
  )
  lines.push("")
  if (requirements.rows.length === 0) {
    lines.push("No requirement was extracted for this scope.")
    lines.push("")
    return lines
  }
  const rows = requirements.rows
    .slice(0, 60)
    .map((row) => [
      `\`${row.id}\``,
      row.source,
      row.status,
      row.subsystems.slice(0, 3).join(", ") || "—",
      row.files.slice(0, 3).join(", ") || "—",
    ])
  lines.push(
    ...renderMarkdownTable(["requirement", "source", "status", "subsystems", "files"], rows, [
      "left",
      "left",
      "left",
      "left",
      "left",
    ]),
  )
  if (requirements.rows.length > 60) lines.push(`- … ${requirements.rows.length - 60} more requirement(s)`)
  const unchecked = requirements.rows.filter((row) => row.status === "unchecked")
  if (unchecked.length > 0) {
    lines.push("")
    lines.push(`Unchecked requirements (${unchecked.length}) — the run is incomplete:`)
    for (const row of unchecked) lines.push(`- \`${row.id}\` — ${markdownCell(row.reason)}`)
  }
  lines.push("")
  return lines
}
export function renderReviewSection(data: AuditReportData): string[] {
  if (!data.review) return []
  const review = data.review
  const lines = ["## Review verdicts (aggregated, no new LLM pass)", ""]
  lines.push(`- Run: \`${review.run}\``)
  lines.push(
    `- Item-review verdicts: **${review.verdicts}** (approved ${review.approved}, rejected ${review.rejected})`,
  )
  lines.push(`- Adversarial re-reviews confirmed: **${review.confirmed}**; escaped defects: **${review.escaped}**`)
  lines.push(
    `- Reviewer precision: ${review.precision === null ? "n/a (no adversarial re-review recorded)" : `${(review.precision * 100).toFixed(1)}%`}${review.belowThreshold ? " — below threshold" : ""}`,
  )
  lines.push("")
  return lines
}
export function renderRoutingSection(data: AuditReportData): string[] {
  if (!data.routing) return []
  const lines = ["## Routing matrix", ""]
  lines.push(
    `Applicable \`domain × stack\` cells: **${data.routing.cells}**; checked **${data.routing.checked}**, unchecked **${data.routing.unchecked}**.`,
  )
  lines.push("")
  for (const row of data.routing.rows.slice(0, 80)) {
    lines.push(`- \`${row.cell}\` — ${row.files} file(s) — ${row.status}`)
  }
  if (data.routing.rows.length > 80) lines.push(`- … ${data.routing.rows.length - 80} more cell(s)`)
  lines.push("")
  return lines
}
