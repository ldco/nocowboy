/**
 * Previous-run comparison rows for the publishable project-audit report.
 *
 * Pure: takes the previous sidecar and the current counts/domains/risk.
 */

import type { MarketPreviousRun } from "./market-previous"

export interface MarketPreviousComparison {
  previous: MarketPreviousRun
  rows: Array<{ metric: string; previous: string; current: string; delta: string }>
  changedDomains: Array<{ id: string; from: string; to: string }>
  note: string
}

interface ComparisonCounts {
  totalFindings: number
  confirmed: number
  hypothesis: number
  uncheckedZones: number
  domainsUnchecked: number
}

interface ComparisonDomain {
  id: string
  status: string
}

interface ComparisonRisk {
  score: number
  band: string
}

interface MarketComparisonInput {
  previous: MarketPreviousRun | undefined
  counts: ComparisonCounts
  domains: readonly ComparisonDomain[]
  risk: ComparisonRisk
}

/** `+3 (worse)` and `-2 (better)`; every metric here is higher-is-worse. */
function delta(previous: number | null, current: number): string {
  if (previous === null) return "n/a"
  const change = current - previous
  if (change === 0) return "0"
  if (change > 0) return `+${change} worse`
  return `${change} better`
}

function comparisonRows(
  previous: MarketPreviousRun,
  counts: ComparisonCounts,
  risk: ComparisonRisk,
): MarketPreviousComparison["rows"] {
  return [
    {
      metric: "total findings",
      previous: previous.findings === null ? "n/a" : String(previous.findings),
      current: String(counts.totalFindings),
      delta: delta(previous.findings, counts.totalFindings),
    },
    {
      metric: "confirmed findings",
      previous: previous.confirmed === null ? "n/a" : String(previous.confirmed),
      current: String(counts.confirmed),
      delta: delta(previous.confirmed, counts.confirmed),
    },
    {
      metric: "hypothesis findings",
      previous: previous.hypothesis === null ? "n/a" : String(previous.hypothesis),
      current: String(counts.hypothesis),
      delta: delta(previous.hypothesis, counts.hypothesis),
    },
    {
      metric: "unchecked zones",
      previous: previous.uncheckedZones === null ? "n/a" : String(previous.uncheckedZones),
      current: String(counts.uncheckedZones),
      delta: delta(previous.uncheckedZones, counts.uncheckedZones),
    },
    {
      metric: "unchecked domains",
      previous: previous.uncheckedDomains === null ? "n/a" : String(previous.uncheckedDomains),
      current: String(counts.domainsUnchecked),
      delta: delta(previous.uncheckedDomains, counts.domainsUnchecked),
    },
    {
      metric: "risk score (higher is worse)",
      previous:
        previous.riskScore === null
          ? "n/a"
          : `${previous.riskScore}${previous.riskBand ? ` (${previous.riskBand})` : ""}`,
      current: `${risk.score} (${risk.band})`,
      delta: previous.riskScore === null ? "n/a" : delta(previous.riskScore, risk.score),
    },
  ]
}

function changedDomains(
  previous: MarketPreviousRun,
  domains: readonly ComparisonDomain[],
): MarketPreviousComparison["changedDomains"] {
  const changed: MarketPreviousComparison["changedDomains"] = []
  if (previous.domainStatus.length === 0) return changed
  const before = new Map(previous.domainStatus.map((row) => [row.id, row.status]))
  for (const domain of domains) {
    const from = before.get(domain.id)
    if (from && from !== domain.status) changed.push({ id: domain.id, from, to: domain.status })
  }
  return changed
}

function comparisonNote(
  previous: MarketPreviousRun,
  changed: MarketPreviousComparison["changedDomains"],
): string {
  if (previous.domainStatus.length === 0) {
    return "Note: the previous run recorded no per-domain status (older artifact), so only the totals are compared"
  }
  if (changed.length === 0) return "Note: no domain changed status since the previous run"
  return `Note: ${changed.length} domain(s) changed status since the previous run`
}

export function buildComparison(input: MarketComparisonInput): MarketPreviousComparison | undefined {
  const previous = input.previous
  if (!previous) return undefined
  if (previous.error) {
    return {
      previous,
      rows: [],
      changedDomains: [],
      note: `the previous sidecar \`${previous.path}\` could not be read (${previous.error}); the trend is unchecked, not "improved"`,
    }
  }
  const rows = comparisonRows(previous, input.counts, input.risk)
  const changed = changedDomains(previous, input.domains)
  return { previous, rows, changedDomains: changed, note: comparisonNote(previous, changed) }
}
