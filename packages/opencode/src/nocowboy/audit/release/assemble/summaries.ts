// Human-facing summaries of the agent pass, requirement coverage and routing.

import { compareCodepoints } from "../../markdown"
import type { AuditWorkflowResult } from "../../workflow"
import type { AuditReportData } from "../types/data"

/** The agent pass, summarised per domain. */
export function agentSummary(workflow: AuditWorkflowResult): AuditReportData["agent"] {
  const semantic = workflow.semantic
  if (!semantic) return undefined
  const semanticConfirmed = new Set(workflow.sections.confirmed.map((finding) => finding.id))
  const byDomain = new Map<string, { domain: string; findings: number; confirmed: number }>()
  for (const result of semantic.results ?? []) {
    const domain = result.domain ?? "semantic"
    const row = byDomain.get(domain) ?? { domain, findings: 0, confirmed: 0 }
    row.findings += result.findings.length
    row.confirmed += result.findings.filter((finding) => semanticConfirmed.has(finding.id)).length
    byDomain.set(domain, row)
  }
  return {
    ...(semantic.usage?.model ? { model: semantic.usage.model } : {}),
    ...(semantic.usage ? { calls: semantic.usage.calls } : {}),
    ...(semantic.usage?.tokens !== undefined ? { tokens: semantic.usage.tokens } : {}),
    costUsd: semantic.costUsd,
    elapsedMs: semantic.elapsedMs,
    cacheHits: semantic.cacheHits,
    checked: semantic.coverage.checked.length,
    unchecked: semantic.coverage.unchecked.length,
    findings: semantic.findings.length,
    byDomain: [...byDomain.values()].sort(
      (left, right) => right.findings - left.findings || compareCodepoints(left.domain, right.domain),
    ),
    ...(semantic.policy ? { policy: semantic.policy } : {}),
  }
}

export function requirementsSummary(workflow: AuditWorkflowResult): AuditReportData["requirements"] {
  const coverage = workflow.requirements?.coverage
  if (!coverage) return undefined
  return {
    total: coverage.total,
    mapped: coverage.mapped,
    scan: coverage.scan,
    unchecked: coverage.unchecked,
    rows: coverage.entries.map((entry) => ({
      id: entry.id,
      source: entry.source,
      status: entry.status,
      subsystems: entry.subsystems,
      files: entry.files,
      reason: entry.reason,
    })),
  }
}

export function routingSummary(workflow: AuditWorkflowResult): AuditReportData["routing"] {
  const routing = workflow.routing
  if (!routing) return undefined
  const ran = new Set(routing.ran)
  return {
    cells: routing.cells.length,
    checked: routing.ran.length,
    unchecked: routing.unchecked.length,
    rows: routing.cells.map((cell) => ({
      cell: `${cell.domain}:${cell.stack}:${cell.module}:${cell.language}`,
      files: cell.paths.length,
      status: ran.has(`${cell.domain}:${cell.stack}:${cell.module}:${cell.language}`)
        ? ("checked" as const)
        : ("unchecked" as const),
    })),
  }
}
