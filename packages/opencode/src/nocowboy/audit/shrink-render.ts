/**
 * Human-readable shrink report rendering.
 */

interface FixedEntry {
  id: string
  ruleId: string
  path: string
  ageDays?: number
}

interface RuleRow {
  ruleId: string
  count: number
  action: string
  owner?: string
}

interface AreaRow {
  area: string
  count: number
}

interface AgeSummary {
  known: number
  unknown: number
  medianDays?: number
  oldest?: { id: string; ageDays: number }
}

interface BudgetResult {
  release: string
  current: number
  target: number
  start: number
  shrink: number
  ok: boolean
  excess: number
}

interface ShrinkReportView {
  kind: string
  annotated: boolean
  entries: number
  fixed: readonly FixedEntry[]
  topRules: readonly RuleRow[]
  topAreas: readonly AreaRow[]
  ages: AgeSummary
  expired: readonly FixedEntry[]
  budget?: BudgetResult
}

function fixedLine(entry: FixedEntry): string {
  const age = entry.ageDays === undefined ? "age ?" : `age ${entry.ageDays}d`
  return `    ${entry.id} ${entry.ruleId} ${entry.path} (${age})`
}

function fixedSection(entries: readonly FixedEntry[], limit: number): string[] {
  if (entries.length === 0) return []
  const lines = ["  fixed:"]
  for (const entry of entries.slice(0, limit)) lines.push(fixedLine(entry))
  if (entries.length > limit) lines.push(`    … ${entries.length - limit} more fixed`)
  return lines
}

function topRulesSection(rows: readonly RuleRow[]): string[] {
  if (rows.length === 0) return []
  const lines = ["  top rules:"]
  for (const row of rows) {
    lines.push(`    ${row.ruleId} ${row.count} — ${row.action}${row.owner ? ` (owner ${row.owner})` : ""}`)
  }
  return lines
}

function topAreasSection(rows: readonly AreaRow[]): string[] {
  if (rows.length === 0) return []
  const lines = ["  top areas:"]
  for (const row of rows) lines.push(`    ${row.area} ${row.count}`)
  return lines
}

function ageLine(age: AgeSummary): string {
  const parts = [`median ${age.medianDays === undefined ? "?" : `${age.medianDays}d`}`]
  if (age.oldest) parts.push(`oldest ${age.oldest.ageDays}d (${age.oldest.id})`)
  if (age.unknown > 0) parts.push(`${age.unknown} unknown`)
  return `  age: ${parts.join(", ")}`
}

function expiredSection(entries: readonly FixedEntry[], limit: number): string[] {
  if (entries.length === 0) return []
  const lines = [
    `  expired: ${entries.length} accepted entr${entries.length === 1 ? "y" : "ies"} past expiry`,
  ]
  for (const entry of entries.slice(0, limit)) lines.push(fixedLine(entry))
  if (entries.length > limit) lines.push(`    … ${entries.length - limit} more expired`)
  return lines
}

function budgetSection(budget: BudgetResult | undefined): string[] {
  if (!budget) return []
  return [
    `  budget ${budget.release}: ${budget.current} / ${budget.target} (start ${budget.start}, -${Math.round(budget.shrink * 1000) / 10}%) ${budget.ok ? "OK" : `over by ${budget.excess}`}`,
  ]
}

/** Human-readable shrink report; `audit project-audit` prints this after the ratchet. */
export function renderShrinkReport(report: ShrinkReportView, limits: { fixed?: number; expired?: number } = {}): string {
  const fixedLimit = limits.fixed ?? 20
  const expiredLimit = limits.expired ?? 10
  const lines = [
    `shrink report [${report.kind}]: ${report.entries} entr${report.entries === 1 ? "y" : "ies"}, ${report.fixed.length} fixed`,
    ...(report.annotated
      ? []
      : ["  notes: owner/reason/expiry unavailable (scripts/audit-baseline-notes.json missing or incomplete)"]),
    ...fixedSection(report.fixed, fixedLimit),
    ...topRulesSection(report.topRules),
    ...topAreasSection(report.topAreas),
    ageLine(report.ages),
    ...expiredSection(report.expired, expiredLimit),
    ...budgetSection(report.budget),
  ]
  return lines.join("\n")
}
