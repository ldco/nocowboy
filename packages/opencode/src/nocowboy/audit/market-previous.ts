/**
 * Previous-run comparison for the publishable project-audit report.
 *
 * Reads the earlier JSON sidecar (strictly earlier than the run date) and
 * builds the trend rows: totals, risk score and per-domain status changes.
 * Pure except for reading the sidecar in `readPreviousRun`.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { compareCodepoints } from "./markdown"

/** A previous project-audit run, read from its JSON sidecar. */
export interface MarketPreviousRun {
  date: string
  path: string
  findings: number | null
  confirmed: number | null
  hypothesis: number | null
  uncheckedZones: number | null
  uncheckedDomains: number | null
  riskScore: number | null
  riskBand: string | null
  domainStatus: Array<{ id: string; status: string }>
  /** Set when the sidecar exists but could not be read as a report. */
  error?: string
}

const PREVIOUS_REPORT = new RegExp("^(\\d{4}-\\d{2}-\\d{2})-project-audit\\.json$")
const LEGACY_REPORT = new RegExp("^(\\d{4}-\\d{2}-\\d{2})-audit\\.json$")

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function arrayLength(value: unknown): number | null {
  return Array.isArray(value) ? value.length : null
}

function candidateRuns(dir: string): Array<{ date: string; name: string }> {
  const candidates: Array<{ date: string; name: string }> = []
  for (const name of readdirSync(dir)) {
    const current = PREVIOUS_REPORT.exec(name)
    if (current) candidates.push({ date: current[1] ?? "", name })
    const legacy = LEGACY_REPORT.exec(name)
    if (legacy) candidates.push({ date: legacy[1] ?? "", name })
  }
  return candidates
}

function withSidecar(path: string, empty: MarketPreviousRun): MarketPreviousRun {
  let data: Record<string, unknown>
  try {
    data = JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>
  } catch (error) {
    return { ...empty, error: error instanceof Error ? error.message : String(error) }
  }
  const market = (data.market ?? {}) as Record<string, unknown>
  const risk = (market.risk ?? {}) as Record<string, unknown>
  const counts = (market.counts ?? {}) as Record<string, unknown>
  const domains = Array.isArray(market.domains) ? (market.domains as Array<Record<string, unknown>>) : []
  return {
    ...empty,
    findings: numberOrNull(counts.totalFindings) ?? numberOrNull(data.findings),
    confirmed: numberOrNull(counts.confirmed) ?? arrayLength(data.confirmed),
    hypothesis: numberOrNull(counts.hypothesis) ?? arrayLength(data.hypothesis),
    uncheckedZones: numberOrNull(counts.uncheckedZones) ?? arrayLength(data.unchecked),
    uncheckedDomains: numberOrNull(counts.domainsUnchecked),
    riskScore: numberOrNull(risk.score),
    riskBand: typeof risk.band === "string" ? risk.band : null,
    domainStatus: domains
      .filter((row) => typeof row.id === "string" && typeof row.status === "string")
      .map((row) => ({ id: row.id as string, status: row.status as string }))
      .sort((left, right) => compareCodepoints(left.id, right.id)),
  }
}

/**
 * Read the JSON sidecar of the most recent project-audit run **strictly earlier**
 * than `date` under `docs/audit`.
 *
 * Strictly earlier is deliberate: the artifact being written today is not its
 * own baseline, so running twice on the same day produces identical bytes. A
 * same-day re-run therefore has no trend rather than a self-comparison.
 */
export function readPreviousRun(root: string, date: string): MarketPreviousRun | undefined {
  const dir = join(root, "docs", "audit")
  if (!existsSync(dir)) return undefined
  const earlier = candidateRuns(dir)
    .filter((candidate) => candidate.date !== "" && candidate.date < date)
    .sort((left, right) => compareCodepoints(left.date, right.date) || compareCodepoints(left.name, right.name))
  const chosen = earlier[earlier.length - 1]
  if (!chosen) return undefined
  const empty: MarketPreviousRun = {
    date: chosen.date,
    path: `docs/audit/${chosen.name}`,
    findings: null,
    confirmed: null,
    hypothesis: null,
    uncheckedZones: null,
    uncheckedDomains: null,
    riskScore: null,
    riskBand: null,
    domainStatus: [],
  }
  return withSidecar(join(dir, chosen.name), empty)
}
