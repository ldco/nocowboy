/**
 * Publishable project-audit report (`docs/audit/<date>-project-audit.md`).
 *
 * The engineering report answers "what did each detector say". This module
 * answers the questions a human asks before reading any of it:
 *
 *   - how bad is it: one risk score, its drivers and the method behind it;
 *   - which domains actually ran, and which did not (a coverage map);
 *   - what RISE checked for this artifact kind (per profile);
 *   - is the MCP surface hygienic;
 *   - what changed since the previous run;
 *   - every finding with its evidence, repro, cost attribution and trend.
 *
 * Honesty rules, enforced by construction and by tests:
 *
 *   - a domain whose section did not run is `unchecked` with a reason; it can
 *     carry no findings, and the word "clean" is never rendered for it;
 *   - the coverage map cannot silently drop a domain: `buildDomainLedger`
 *     refuses an incomplete input or a duplicated one;
 *   - the risk score is derived from the run's own findings and named holes,
 *     never a constant: every component prints its count and its points;
 *   - the previous-run comparison reads only an earlier-dated sidecar, so two
 *     identical runs on the same date produce the same bytes; a missing
 *     previous run is `unchecked`, not "improved".
 *
 * Deterministic: no clock, no locale, and no iteration over an unordered map
 * without a sort. The same inputs render the same bytes.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import type { AuditFinding, FindingSeverity } from "./finding"
import { compareCodepoints, markdownCell, renderMarkdownTable } from "./markdown"
import type { RiseProfileCoverage } from "./rules/architecture/types"
import type { StackPackCoverage } from "./stacks/types"

/** The domains the publishable report must account for, in reading order. */
export const MARKET_DOMAINS = [
  "ui-ux",
  "design",
  "security",
  "legal",
  "api",
  "db",
  "devops",
  "deps",
  "perf",
  "code-quality",
] as const

export type MarketDomainId = (typeof MARKET_DOMAINS)[number]

/** Human titles, matched to the roadmap's domain list. */
export const MARKET_DOMAIN_TITLES: Readonly<Record<MarketDomainId, string>> = {
  "ui-ux": "UI/UX",
  design: "Design",
  security: "Security",
  legal: "Legal and 152-FZ",
  api: "API",
  db: "Database",
  devops: "DevOps and infrastructure",
  deps: "Dependencies",
  perf: "Performance",
  "code-quality": "Code quality",
}

export interface MarketDomainInput {
  id: MarketDomainId
  /**
   * Heading of the section that carries this domain's detail. Absent means the
   * domain did not run in this run: it is `unchecked`, never clean.
   */
  section?: string
  /** Files the domain inspected. */
  files: number | null
  /** Findings the domain produced. */
  findings: number
  /** Of `findings`, how many are confirmed. */
  confirmed: number
  /** Named holes inside a domain that did run (no adapter, manual control). */
  holes?: number
  /** Why the domain is unchecked. Required without a section. */
  reason?: string
}

interface MarketDomainRow {
  id: MarketDomainId
  title: string
  status: "checked" | "unchecked"
  section: string | null
  files: number | null
  findings: number
  confirmed: number
  holes: number
  reason: string | null
}

/**
 * Build the coverage map.
 *
 * Refuses an input that misses a domain (the report would silently hide it) or
 * names one twice (the reader could see two numbers for one domain), and
 * refuses a domain that claims findings without a section to show them in.
 */
export function buildDomainLedger(inputs: readonly MarketDomainInput[]): MarketDomainRow[] {
  const byId = new Map<MarketDomainId, MarketDomainInput>()
  for (const input of inputs) {
    if (!(MARKET_DOMAINS as readonly string[]).includes(input.id)) {
      throw new Error(`market report: unknown audit domain "${input.id}"`)
    }
    if (byId.has(input.id)) throw new Error(`market report: domain "${input.id}" is listed twice`)
    byId.set(input.id, input)
  }
  const missing = MARKET_DOMAINS.filter((id) => !byId.has(id))
  if (missing.length > 0) {
    throw new Error(`market report: the coverage map is missing domain(s): ${missing.join(", ")}`)
  }
  return MARKET_DOMAINS.map((id) => {
    const input = byId.get(id)
    if (!input) throw new Error(`market report: the coverage map is missing domain(s): ${id}`)
    if (!input.section) {
      if (input.findings !== 0 || input.confirmed !== 0) {
        throw new Error(
          `market report: domain "${id}" reports ${input.findings} finding(s) but no section; ` +
            "a domain that did not run cannot carry findings",
        )
      }
      if (!input.reason?.trim()) {
        throw new Error(`market report: unchecked domain "${id}" must name why it did not run`)
      }
    }
    return {
      id,
      title: MARKET_DOMAIN_TITLES[id],
      status: input.section ? "checked" : "unchecked",
      section: input.section ?? null,
      files: input.section ? input.files : null,
      findings: input.section ? input.findings : 0,
      confirmed: input.section ? input.confirmed : 0,
      holes: input.section ? (input.holes ?? 0) : 0,
      reason: input.section ? null : (input.reason?.trim() ?? null),
    } satisfies MarketDomainRow
  })
}

type RiskBand = "low" | "moderate" | "elevated" | "high" | "critical"

/** One contribution to the risk score; `count` and `points` are both printed. */
interface RiskComponent {
  id: string
  label: string
  count: number
  points: number
}

interface MarketRiskScore {
  /** 0..100, higher is worse. */
  score: number
  band: RiskBand
  points: number
  components: RiskComponent[]
  method: string
}

/** Confirmed findings weigh their severity in full. */
const CONFIRMED_WEIGHT: Readonly<Record<FindingSeverity, number>> = {
  info: 1,
  warning: 3,
  error: 6,
  critical: 10,
}

/** A hypothesis is a suspicion: it weighs a fraction of the same severity. */
const HYPOTHESIS_WEIGHT: Readonly<Record<FindingSeverity, number>> = {
  info: 0,
  warning: 1,
  error: 2,
  critical: 3,
}

/** A domain that did not run is a hole in the audit, not a pass. */
const UNCHECKED_DOMAIN_POINTS = 4
/** A named hole inside a domain (missing adapter, manual control). */
const UNCHECKED_ZONE_POINTS = 1
/** A confirmed finding nobody independently verified. */
const UNVERIFIED_CONFIRMED_POINTS = 1

/** Saturating map from raw points to 0..100: monotone, asymptotic, rounded. */
export function riskScoreFromPoints(points: number): number {
  const safe = Math.max(0, points)
  return Math.round((100 * safe) / (safe + 50))
}

export function riskBand(score: number): RiskBand {
  if (score < 20) return "low"
  if (score < 40) return "moderate"
  if (score < 60) return "elevated"
  if (score < 80) return "high"
  return "critical"
}

const RISK_METHOD =
  "points = confirmed findings (critical 10, error 6, warning 3, info 1 each) + hypothesis findings " +
  "(critical 3, error 2, warning 1, info 0 each) + 4 per unchecked domain + 1 per named unchecked zone " +
  "+ 1 per confirmed finding without an independent verdict. " +
  "score = round(100 × points ÷ (points + 50)). Higher is worse; 0 means nothing was found in a run " +
  "that covered every domain."

interface RiskInput {
  confirmed: readonly AuditFinding[]
  hypothesis: readonly AuditFinding[]
  domains: readonly MarketDomainRow[]
  /** Named unchecked zones inside the run (uncovered subsystems + requirements). */
  uncheckedZones: number
  /** Confirmed findings with no recorded independent verdict. */
  unverifiedConfirmed: number
}

function sumSeverity(findings: readonly AuditFinding[], weights: Readonly<Record<FindingSeverity, number>>): number {
  return findings.reduce((sum, finding) => sum + weights[finding.severity], 0)
}

/** Deterministic risk score with its drivers, derived only from the run. */
export function buildRiskScore(input: RiskInput): MarketRiskScore {
  const uncheckedDomains = input.domains.filter((domain) => domain.status === "unchecked")
  const components: RiskComponent[] = [
    {
      id: "confirmed",
      label: "confirmed findings",
      count: input.confirmed.length,
      points: sumSeverity(input.confirmed, CONFIRMED_WEIGHT),
    },
    {
      id: "hypothesis",
      label: "hypothesis findings",
      count: input.hypothesis.length,
      points: sumSeverity(input.hypothesis, HYPOTHESIS_WEIGHT),
    },
    {
      id: "domains",
      label: "unchecked domains",
      count: uncheckedDomains.length,
      points: uncheckedDomains.length * UNCHECKED_DOMAIN_POINTS,
    },
    {
      id: "zones",
      label: "named unchecked zones",
      count: input.uncheckedZones,
      points: input.uncheckedZones * UNCHECKED_ZONE_POINTS,
    },
    {
      id: "unverified",
      label: "confirmed findings without an independent verdict",
      count: input.unverifiedConfirmed,
      points: input.unverifiedConfirmed * UNVERIFIED_CONFIRMED_POINTS,
    },
  ]
  const points = components.reduce((sum, component) => sum + component.points, 0)
  const score = riskScoreFromPoints(points)
  return { score, band: riskBand(score), points, components, method: RISK_METHOD }
}

/** One detected StackPack, reduced to what the coverage map needs. */
interface MarketStackRow {
  id: string
  /** Package the pack was detected in; a monorepo detects the same pack many times. */
  packageRoot: string
  language: string
  frameworks: string[]
  status: StackPackCoverage["status"]
  findings: number
  reason: string | null
}

export function stackRows(coverage: readonly StackPackCoverage[]): MarketStackRow[] {
  return coverage.map((entry) => ({
    id: entry.id,
    packageRoot: entry.packageRoot,
    language: entry.language,
    frameworks: [...entry.frameworks].sort((left, right) => compareCodepoints(left, right)),
    status: entry.status,
    findings: entry.findings,
    reason: entry.reason ?? null,
  }))
}

/** One artifact profile row (RISE applied per profile). */
interface MarketProfileRow {
  id: string
  title: string
  status: RiseProfileCoverage["status"]
  files: number
  findings: number
  checks: number
  ranChecks: number
  reason: string | null
}

export function profileRows(profiles: readonly RiseProfileCoverage[]): MarketProfileRow[] {
  return profiles.map((profile) => ({
    id: profile.id,
    title: profile.title,
    status: profile.status,
    files: profile.files,
    findings: profile.findings,
    checks: profile.checks.length,
    ranChecks: profile.ranChecks.length,
    reason: profile.reason ?? null,
  }))
}

/** MCP declaration hygiene, reduced for rendering and for the JSON sidecar. */
export interface MarketMcpReport {
  /** Config surfaces audited, repository-relative. */
  configs: string[]
  /** Config surfaces discovered but unreadable; never silently clean. */
  skipped: Array<{ path: string; reason: string }>
  servers: Array<{
    name: string
    source: string
    enabled: boolean
    transport: string
    status: string
    reason: string
  }>
  failure?: string
  findings: Array<{
    source: string
    server: string
    kind: string
    severity: string
    reason: string
  }>
  /** Tool-level (RISE MCP profile) row; `null` when the profile is undetected. */
  tools: MarketProfileRow | null
}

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

interface MarketPreviousComparison {
  previous: MarketPreviousRun
  rows: Array<{ metric: string; previous: string; current: string; delta: string }>
  changedDomains: Array<{ id: string; from: string; to: string }>
  note: string
}

const PREVIOUS_REPORT = new RegExp("^(\\d{4}-\\d{2}-\\d{2})-project-audit\\.json$")
const LEGACY_REPORT = new RegExp("^(\\d{4}-\\d{2}-\\d{2})-audit\\.json$")

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function arrayLength(value: unknown): number | null {
  return Array.isArray(value) ? value.length : null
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
  const candidates: Array<{ date: string; name: string }> = []
  for (const name of readdirSync(dir)) {
    const current = PREVIOUS_REPORT.exec(name)
    if (current) candidates.push({ date: current[1] ?? "", name })
    const legacy = LEGACY_REPORT.exec(name)
    if (legacy) candidates.push({ date: legacy[1] ?? "", name })
  }
  const earlier = candidates
    .filter((candidate) => candidate.date !== "" && candidate.date < date)
    .sort((left, right) => compareCodepoints(left.date, right.date) || compareCodepoints(left.name, right.name))
  const chosen = earlier[earlier.length - 1]
  if (!chosen) return undefined
  const previousDate = chosen.date
  const path = join(dir, chosen.name)
  const relative = `docs/audit/${chosen.name}`
  const empty: MarketPreviousRun = {
    date: previousDate,
    path: relative,
    findings: null,
    confirmed: null,
    hypothesis: null,
    uncheckedZones: null,
    uncheckedDomains: null,
    riskScore: null,
    riskBand: null,
    domainStatus: [],
  }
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

/** `+3 (worse)` and `-2 (better)`; every metric here is higher-is-worse. */
function delta(previous: number | null, current: number): string {
  if (previous === null) return "n/a"
  const change = current - previous
  if (change === 0) return "0"
  if (change > 0) return `+${change} worse`
  return `${change} better`
}

interface MarketComparisonInput {
  previous: MarketPreviousRun | undefined
  counts: MarketCounts
  domains: readonly MarketDomainRow[]
  risk: MarketRiskScore
}

function buildComparison(input: MarketComparisonInput): MarketPreviousComparison | undefined {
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
  const rows: MarketPreviousComparison["rows"] = [
    {
      metric: "total findings",
      previous: previous.findings === null ? "n/a" : String(previous.findings),
      current: String(input.counts.totalFindings),
      delta: delta(previous.findings, input.counts.totalFindings),
    },
    {
      metric: "confirmed findings",
      previous: previous.confirmed === null ? "n/a" : String(previous.confirmed),
      current: String(input.counts.confirmed),
      delta: delta(previous.confirmed, input.counts.confirmed),
    },
    {
      metric: "hypothesis findings",
      previous: previous.hypothesis === null ? "n/a" : String(previous.hypothesis),
      current: String(input.counts.hypothesis),
      delta: delta(previous.hypothesis, input.counts.hypothesis),
    },
    {
      metric: "unchecked zones",
      previous: previous.uncheckedZones === null ? "n/a" : String(previous.uncheckedZones),
      current: String(input.counts.uncheckedZones),
      delta: delta(previous.uncheckedZones, input.counts.uncheckedZones),
    },
    {
      metric: "unchecked domains",
      previous: previous.uncheckedDomains === null ? "n/a" : String(previous.uncheckedDomains),
      current: String(input.counts.domainsUnchecked),
      delta: delta(previous.uncheckedDomains, input.counts.domainsUnchecked),
    },
    {
      metric: "risk score (higher is worse)",
      previous: previous.riskScore === null ? "n/a" : `${previous.riskScore}${previous.riskBand ? ` (${previous.riskBand})` : ""}`,
      current: `${input.risk.score} (${input.risk.band})`,
      delta: previous.riskScore === null ? "n/a" : delta(previous.riskScore, input.risk.score),
    },
  ]
  const changedDomains: MarketPreviousComparison["changedDomains"] = []
  if (previous.domainStatus.length > 0) {
    const before = new Map(previous.domainStatus.map((row) => [row.id, row.status]))
    for (const domain of input.domains) {
      const from = before.get(domain.id)
      if (from && from !== domain.status) changedDomains.push({ id: domain.id, from, to: domain.status })
    }
  }
  const note =
    previous.domainStatus.length === 0
      ? "Note: the previous run recorded no per-domain status (older artifact), so only the totals are compared"
      : changedDomains.length === 0
        ? "Note: no domain changed status since the previous run"
        : `Note: ${changedDomains.length} domain(s) changed status since the previous run`
  return { previous, rows, changedDomains, note }
}

/** Run-level counts. Every field comes from the run; none is a constant. */
interface MarketCounts {
  scanFindings: number
  confirmed: number
  hypothesis: number
  /** Findings contributed by the deps, API, DB and profile adapters. */
  domainFindings: number
  totalFindings: number
  filesInScope: number
  domainsChecked: number
  domainsUnchecked: number
  profilesChecked: number
  profilesEmpty: number
  profilesUnchecked: number
  stacksChecked: number
  stacksEmpty: number
  stacksUnchecked: number
  uncheckedZones: number
  uncheckedRequirements: number
  unverifiedConfirmed: number
}

/** Everything the publishable report and the JSON sidecar share. */
export interface MarketSummary {
  version: string
  date: string
  layer: string
  /** Whether the agent pass ran; a scan-only run says so in the summary. */
  agentRan: boolean
  risk: MarketRiskScore
  domains: MarketDomainRow[]
  profiles: MarketProfileRow[]
  stacks: MarketStackRow[]
  mcp: MarketMcpReport
  counts: MarketCounts
  /** Set when the artifact-profile pass threw; every profile is then unchecked. */
  profileFailure?: string
  /** Coarse per-finding trend: confirmed/hypothesis findings already in the accepted baseline. */
  findingTrend: { new: number; known: number }
  previous?: MarketPreviousComparison
  cost: {
    filesInScope: number
    agentCells: number
    agentCostUsd: number
    cacheHits: number
  }
}

export interface MarketBuildInput {
  version: string
  date: string
  layer: string
  agentRan: boolean
  /** Findings the workflow scan produced, before adapter findings are merged. */
  scanFindings: number
  confirmed: readonly AuditFinding[]
  hypothesis: readonly AuditFinding[]
  domainFindings: number
  filesInScope: number
  domains: readonly MarketDomainRow[]
  profiles: readonly RiseProfileCoverage[]
  stacks: readonly StackPackCoverage[]
  mcp: MarketMcpReport
  uncheckedZones: number
  uncheckedRequirements: number
  unverifiedConfirmed: number
  profileFailure?: string
  knownFindingIds: ReadonlySet<string>
  previous?: MarketPreviousRun
  cost: MarketSummary["cost"]
}

/** Assemble the summary, then derive the risk score from its own numbers. */
export function buildMarketSummary(input: MarketBuildInput): MarketSummary {
  const confirmed = input.confirmed.length
  const hypothesis = input.hypothesis.length
  const counts: MarketCounts = {
    scanFindings: input.scanFindings,
    confirmed,
    hypothesis,
    domainFindings: input.domainFindings,
    totalFindings: confirmed + hypothesis,
    filesInScope: input.filesInScope,
    domainsChecked: input.domains.filter((domain) => domain.status === "checked").length,
    domainsUnchecked: input.domains.filter((domain) => domain.status === "unchecked").length,
    profilesChecked: input.profiles.filter((profile) => profile.status === "checked").length,
    profilesEmpty: input.profiles.filter((profile) => profile.status === "empty").length,
    profilesUnchecked: input.profiles.filter((profile) => profile.status === "unchecked").length,
    stacksChecked: input.stacks.filter((stack) => stack.status === "checked").length,
    stacksEmpty: input.stacks.filter((stack) => stack.status === "empty").length,
    stacksUnchecked: input.stacks.filter((stack) => stack.status === "unchecked").length,
    uncheckedZones: input.uncheckedZones,
    uncheckedRequirements: input.uncheckedRequirements,
    unverifiedConfirmed: input.unverifiedConfirmed,
  }
  const risk = buildRiskScore({
    confirmed: input.confirmed,
    hypothesis: input.hypothesis,
    domains: input.domains,
    uncheckedZones: input.uncheckedZones + input.uncheckedRequirements,
    unverifiedConfirmed: input.unverifiedConfirmed,
  })
  const all = input.confirmed.concat(input.hypothesis)
  const known = all.filter((finding) => input.knownFindingIds.has(finding.id)).length
  const summary: MarketSummary = {
    version: input.version,
    date: input.date,
    layer: input.layer,
    agentRan: input.agentRan,
    risk,
    domains: [...input.domains],
    profiles: profileRows(input.profiles),
    stacks: stackRows(input.stacks),
    mcp: input.mcp,
    counts,
    ...(input.profileFailure ? { profileFailure: input.profileFailure } : {}),
    findingTrend: { new: all.length - known, known },
    cost: input.cost,
  }
  const comparison = buildComparison({ previous: input.previous, counts, domains: input.domains, risk })
  return comparison ? { ...summary, previous: comparison } : summary
}

/* ── rendering ─────────────────────────────────────────────────────────── */

function topRules(findings: readonly AuditFinding[], limit: number): Array<{ ruleId: string; count: number }> {
  const counts = new Map<string, number>()
  for (const finding of findings) counts.set(finding.ruleId, (counts.get(finding.ruleId) ?? 0) + 1)
  return [...counts.entries()]
    .map(([ruleId, count]) => ({ ruleId, count }))
    .sort((left, right) => right.count - left.count || compareCodepoints(left.ruleId, right.ruleId))
    .slice(0, limit)
}

/** Findings grouped by severity, so the summary states the worst first. */
function severityLine(findings: readonly AuditFinding[]): string {
  const order: FindingSeverity[] = ["critical", "error", "warning", "info"]
  return order
    .map((severity) => `${severity} ${findings.filter((finding) => finding.severity === severity).length}`)
    .join(", ")
}

interface MarketRenderInput {
  summary: MarketSummary
  /** Confirmed findings, already merged with adapter findings and sorted. */
  confirmed: readonly AuditFinding[]
  /** Hypothesis findings, same contract. */
  hypothesis: readonly AuditFinding[]
  /** `new` or `known` per finding id, from the accepted baseline. */
  trend: Readonly<Record<string, "new" | "known">>
  /** Model identity, when the agent pass ran; used for cost attribution. */
  model?: string
}

function previousLine(summary: MarketSummary): string {
  const previous = summary.previous
  if (!previous) {
    return "Trend: no earlier project-audit sidecar in this tree — the trend is **unchecked**, not \"improved\"."
  }
  if (previous.previous.error) return `Trend: ${previous.note}.`
  const total = previous.rows.find((row) => row.metric === "total findings")
  const risk = previous.rows.find((row) => row.metric.startsWith("risk score"))
  const parts: string[] = []
  if (total) parts.push(`findings ${total.previous} → ${total.current} (${total.delta})`)
  if (risk && risk.previous !== "n/a") parts.push(`risk ${risk.previous} → ${risk.current} (${risk.delta})`)
  else parts.push("risk not recorded in the previous artifact")
  return `Trend vs \`${previous.previous.date}\`: ${parts.join(", ")}. ${previous.note}.`
}

/**
 * Executive summary: the first thing a human reads. It states the verdict, the
 * score, what actually ran, the holes, the cost and the trend — and it never
 * upgrades an unchecked scope to a pass.
 */
export function renderExecutiveSummary(input: MarketRenderInput): string[] {
  const { summary } = input
  const lines = ["## Executive summary", ""]
  lines.push(
    `**Verdict: ${summary.risk.band.toUpperCase()} risk (${summary.risk.score}/100).** ` +
      `${summary.counts.confirmed} confirmed and ${summary.counts.hypothesis} hypothesis finding(s) ` +
      `(confirmed: ${severityLine(input.confirmed) || "none"}; hypothesis: ${severityLine(input.hypothesis) || "none"}) ` +
      `over ${summary.counts.filesInScope} file(s) in scope.`,
  )
  lines.push("")
  lines.push(
    `- Domains: **${summary.counts.domainsChecked}/${summary.domains.length}** checked, ` +
      `**${summary.counts.domainsUnchecked}** unchecked (each named in the coverage map).`,
  )
  lines.push(
    `- Artifact profiles (RISE): **${summary.counts.profilesChecked}** checked, **${summary.counts.profilesEmpty}** empty, ` +
      `**${summary.counts.profilesUnchecked}** unchecked — a detected scaffold is never a pass.`,
  )
  lines.push(
    `- StackPacks: **${summary.stacks.length}** detected — ${summary.counts.stacksChecked} checked, ` +
      `${summary.counts.stacksEmpty} empty, ${summary.counts.stacksUnchecked} unchecked.`,
  )
  lines.push(
    `- Holes: **${summary.counts.uncheckedZones}** named unchecked zone(s) and **${summary.counts.uncheckedRequirements}** unchecked requirement(s). ` +
      "They are reported, not counted as clean.",
  )
  lines.push(`- Evidence: **${summary.counts.unverifiedConfirmed}** confirmed finding(s) have no independent verdict.`)
  lines.push(
    `- Findings: **${summary.counts.totalFindings}** total = ${summary.counts.scanFindings} from the workflow scan ` +
      `+ ${summary.counts.domainFindings} from the deps, API, DB and profile adapters.`,
  )
  const rules = topRules(input.confirmed.concat(input.hypothesis), 3)
  if (rules.length > 0) {
    lines.push(`- Top rules: ${rules.map((rule) => `\`${rule.ruleId}\` (${rule.count})`).join(", ")}.`)
  }
  lines.push(
    `- Agent pass: ${summary.agentRan ? "ran" : "**not run** (scan-only artifact; the agent section says so)"}. ` +
      `Cost: ${summary.cost.agentCells} cell(s), $${summary.cost.agentCostUsd.toFixed(4)}, ${summary.cost.cacheHits} cache hit(s).`,
  )
  lines.push(`- ${previousLine(summary)}`)
  lines.push("")
  lines.push(
    "This report is generated from one run of the audit engine. A domain marked `unchecked` did not run: " +
      "the absence of findings there is a gap in coverage, not evidence of quality.",
  )
  lines.push("")
  return lines
}

/** Risk score with every driver visible and the method stated verbatim. */
export function renderRiskScore(summary: MarketSummary): string[] {
  const risk = summary.risk
  const lines = ["## Risk score", ""]
  lines.push(`- Score: **${risk.score}/100** — band **${risk.band}** (${risk.points} raw point(s)).`)
  lines.push("- Bands: low < 20, moderate < 40, elevated < 60, high < 80, critical ≥ 80.")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["driver", "count", "points"],
      risk.components.map((component) => [component.label, String(component.count), String(component.points)]),
      ["left", "right", "right"],
    ),
  )
  lines.push("")
  lines.push(`Method: ${risk.method}`)
  lines.push("")
  return lines
}

function sectionLabel(row: MarketDomainRow): string {
  if (row.section) return `\`## ${row.section}\``
  return `unchecked: ${row.reason ?? "no reason recorded"}`
}

/** Coverage map: every domain, every profile, every StackPack, holes named. */
export function renderCoverageMap(summary: MarketSummary): string[] {
  const lines = ["## Coverage map", ""]
  lines.push("### Domains")
  lines.push("")
  lines.push(
    "Domain counts are per-domain scope and may overlap: one finding can belong to several domains " +
      "(a markup finding is both UI/UX and design), so the column does not sum to the run total.",
  )
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["domain", "status", "files", "findings", "confirmed", "named holes", "detail"],
      summary.domains.map((row) => [
        `\`${row.id}\` ${row.title}`,
        row.status,
        row.files === null ? "—" : String(row.files),
        String(row.findings),
        String(row.confirmed),
        String(row.holes),
        sectionLabel(row),
      ]),
      ["left", "left", "right", "right", "right", "right", "left"],
    ),
  )
  lines.push("")
  lines.push("### Artifact profiles (RISE applied per profile)")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["profile", "status", "files", "findings", "checks run", "note"],
      summary.profiles.map((row) => [
        `\`${row.id}\` ${row.title}`,
        row.status,
        String(row.files),
        String(row.findings),
        `${row.ranChecks}/${row.checks}`,
        row.reason ?? (row.status === "empty" ? "not detected in this tree" : "—"),
      ]),
      ["left", "left", "right", "right", "left", "left"],
    ),
  )
  lines.push("")
  lines.push("### StackPacks")
  lines.push("")
  if (summary.stacks.length === 0) {
    lines.push("No StackPack was detected in this tree; the per-StackPack table is empty, not clean.")
  } else {
    lines.push(
      ...renderMarkdownTable(
        ["pack", "package", "language", "frameworks", "status", "findings", "note"],
        summary.stacks.map((row) => [
          `\`${row.id}\``,
          `\`${row.packageRoot === "" ? "." : row.packageRoot}\``,
          row.language,
          row.frameworks.join(", ") || "—",
          row.status,
          String(row.findings),
          row.reason ?? "—",
        ]),
        ["left", "left", "left", "left", "left", "right", "left"],
      ),
    )
    const notChecked = summary.stacks.filter((row) => row.status !== "checked")
    lines.push("")
    if (notChecked.length === 0) {
      lines.push("Every detected StackPack ran its rules. Rule evidence is in `## Stack packs`.")
    } else {
      lines.push(
        `Not checked (${notChecked.length}): ${notChecked.map((row) => `\`${row.id}\` (${row.reason ?? row.status})`).join(", ")}. ` +
          "A detected framework without a pack is a hole, never a silent clean.",
      )
    }
  }
  lines.push("")
  return lines
}

/** MCP hygiene: declaration-level audit plus the RISE MCP profile. */
export function renderMcpHygiene(mcp: MarketMcpReport): string[] {
  const lines = ["## MCP hygiene", ""]
  if (mcp.failure) {
    lines.push(
      `The MCP declaration audit did not run: ${markdownCell(mcp.failure)}. Declaration hygiene is **unchecked**, not clean.`,
    )
    lines.push("")
  }
  if (mcp.configs.length === 0) {
    lines.push(
      "Config surfaces: **none found** — no MCP server declaration (`nocowboy.json`, `.mcp.json`, ...) exists in this tree. " +
        "Declaration hygiene is `unchecked` here, not clean.",
    )
  } else {
    lines.push(`Config surfaces audited: **${mcp.configs.length}** — ${mcp.configs.map((path) => `\`${path}\``).join(", ")}`)
  }
  if (mcp.skipped.length > 0) {
    lines.push("")
    lines.push("Unreadable surfaces (never treated as clean):")
    for (const entry of mcp.skipped) lines.push(`- \`${entry.path}\` — ${markdownCell(entry.reason)}`)
  }
  lines.push("")
  if (mcp.servers.length === 0) {
    lines.push("Servers: none declared.")
  } else {
    lines.push(
      ...renderMarkdownTable(
        ["server", "source", "enabled", "transport", "status", "reason"],
        mcp.servers.map((server) => [
          `\`${server.name}\``,
          `\`${server.source}\``,
          server.enabled ? "yes" : "no",
          server.transport,
          server.status,
          markdownCell(server.reason),
        ]),
        ["left", "left", "left", "left", "left", "left"],
      ),
    )
  }
  lines.push("")
  if (mcp.findings.length === 0) {
    lines.push(
      mcp.configs.length === 0
        ? "Declaration findings: none — nothing was declared, so nothing was found."
        : "Declaration findings: none in the surfaces audited.",
    )
  } else {
    lines.push(`Declaration findings (${mcp.findings.length}):`)
    for (const finding of mcp.findings) {
      lines.push(
        `- **${finding.severity}** \`${finding.kind}\` ${finding.server ? `\`${finding.server}\`` : "(document)"} in \`${finding.source}\` — ${markdownCell(finding.reason)}`,
      )
    }
  }
  lines.push("")
  const tool = mcp.tools
  if (!tool || tool.status === "empty") {
    lines.push(
      "Tool-level checks (RISE MCP profile): **not applicable** — no MCP server source (tool registration or MCP SDK dependency) was detected.",
    )
  } else {
    lines.push(
      `Tool-level checks (RISE MCP profile): **${tool.status}** — ${tool.ranChecks}/${tool.checks} check(s) ran over ` +
        `${tool.files} file(s), ${tool.findings} finding(s).${tool.reason ? ` ${markdownCell(tool.reason)}` : ""}`,
    )
  }
  lines.push("")
  return lines
}

function profileRuleMatches(profileId: string, ruleId: string): boolean {
  if (profileId === "puppetmaster") return ruleId.startsWith("puppetmaster/")
  return ruleId.startsWith(`rise/${profileId}-`)
}

/**
 * RISE per profile: what each artifact profile declares, what ran, and what a
 * profile finding means. Findings are listed once, in the findings detail
 * section; this section attributes them to their profile.
 */
export function renderProfiles(summary: MarketSummary, findings: readonly AuditFinding[]): string[] {
  const lines = ["## RISE per profile", ""]
  if (summary.profileFailure) {
    lines.push(
      `The artifact-profile pass did not run: ${markdownCell(summary.profileFailure)}. Every profile is **unchecked**, not passed.`,
    )
    lines.push("")
    return lines
  }
  lines.push(
    "A profile instantiates the RISE pillars for one artifact kind. A profile check is never universal, " +
      "so it is reported here and not in the pillar tables.",
  )
  lines.push("")
  const detected = summary.profiles.filter((profile) => profile.status !== "empty")
  if (detected.length === 0) {
    lines.push(
      "No artifact profile was detected in this tree: the web, CLI/TUI, MCP and library checks are `unchecked`, " +
        "not passed.",
    )
    lines.push("")
    return lines
  }
  lines.push(
    ...renderMarkdownTable(
      ["profile", "status", "files", "findings", "checks run", "note"],
      detected.map((profile) => [
        `\`${profile.id}\` ${profile.title}`,
        profile.status,
        String(profile.files),
        String(profile.findings),
        `${profile.ranChecks}/${profile.checks}`,
        profile.reason ?? "—",
      ]),
      ["left", "left", "right", "right", "left", "left"],
    ),
  )
  lines.push("")
  const ruleIds = [...new Set(findings.map((finding) => finding.ruleId))].sort()
  let attributed = 0
  for (const profile of detected) {
    for (const ruleId of ruleIds) {
      if (!profileRuleMatches(profile.id, ruleId)) continue
      const hits = findings.filter((finding) => finding.ruleId === ruleId)
      lines.push(`- \`${profile.id}\` \`${ruleId}\`: ${hits.length} finding(s) — ${markdownCell(hits[0]?.message ?? "")}`)
      attributed += 1
    }
  }
  if (attributed === 0) {
    lines.push("No profile-scoped rule produced a finding in this tree.")
  }
  lines.push("")
  return lines
}

interface FindingsDetailOptions {
  /** Cap per confidence class; the remainder is counted and named. */
  maxFindings?: number
  /** When the agent pass ran: model identity for cost attribution. */
  model?: string
}

/**
 * Findings detail: every listed finding carries its evidence, its repro, its
 * cost attribution and its trend. Cost is deterministic ("0 model calls") or
 * attributed to the run ("agent pass, $X over N cells") — never invented.
 */
export function renderFindingsDetail(
  confirmed: readonly AuditFinding[],
  hypothesis: readonly AuditFinding[],
  trend: Readonly<Record<string, "new" | "known">>,
  cost: MarketSummary["cost"],
  options: FindingsDetailOptions = {},
): string[] {
  const cap = options.maxFindings ?? 40
  const lines = ["## Findings with evidence, repro and trend", ""]
  const model = options.model
  const block = (title: string, findings: readonly AuditFinding[]): void => {
    lines.push(`### ${title} (${findings.length})`)
    lines.push("")
    if (findings.length === 0) {
      lines.push("None.")
      lines.push("")
      return
    }
    for (const finding of findings.slice(0, cap)) {
      lines.push(
        `- \`${finding.path}:${finding.line}\` **${finding.severity}** ${finding.confidence} ` +
          `\`${finding.language}/${finding.ruleId}\` — ${markdownCell(finding.message)}`,
      )
      for (const item of finding.evidence) lines.push(`  - evidence: ${markdownCell(item)}`)
      if (finding.repro.trim()) lines.push(`  - repro: \`${finding.repro.split("\n").join(" ")}\``)
      lines.push(
        `  - cost: ${
          finding.detector === "deterministic"
            ? "deterministic rule scan — 0 model calls"
            : `agent pass${model ? ` (model \`${model}\`)` : ""} — attributed to ${cost.agentCells} cell(s), $${cost.agentCostUsd.toFixed(4)} run spend`
        }`,
      )
      lines.push(`  - trend: ${trend[finding.id] ?? "new"}`)
    }
    if (findings.length > cap) {
      lines.push(`- … ${findings.length - cap} more finding(s) are listed in the JSON sidecar`)
    }
    lines.push("")
  }
  block("Confirmed", confirmed)
  block("Hypothesis", hypothesis)
  return lines
}

/** Previous-run comparison, with an honest "no previous run" branch. */
export function renderPreviousRun(summary: MarketSummary): string[] {
  const lines = ["## Previous run comparison", ""]
  const previous = summary.previous
  if (!previous) {
    lines.push(
      "No earlier project-audit sidecar (`docs/audit/<date>-project-audit.json`) exists before this date. " +
        "The trend is **unchecked**, not \"improved\": a first run has no baseline.",
    )
    lines.push(
      "A same-date re-run is deliberately not compared against itself, so the artifact stays byte-identical across identical runs.",
    )
    lines.push("")
    return lines
  }
  lines.push(
    `- Previous run: \`${previous.previous.path}\`${previous.previous.error ? ` (unreadable: ${markdownCell(previous.previous.error)})` : ""}`,
  )
  if (previous.rows.length > 0) {
    lines.push("")
    lines.push(
      ...renderMarkdownTable(
        ["metric", "previous", "current", "delta"],
        previous.rows.map((row) => [row.metric, row.previous, row.current, row.delta]),
        ["left", "right", "right", "right"],
      ),
    )
  }
  lines.push("")
  lines.push(previous.note + ".")
  if (previous.changedDomains.length > 0) {
    lines.push("")
    lines.push("Domains that changed status:")
    for (const change of previous.changedDomains) lines.push(`- \`${change.id}\`: ${change.from} → ${change.to}`)
  }
  lines.push("")
  return lines
}

/**
 * The full set of market sections, in reading order. The caller places them in
 * the document; the engineering sections follow below.
 */
export function renderMarketSections(input: MarketRenderInput): string[] {
  return [
    ...renderExecutiveSummary(input),
    ...renderRiskScore(input.summary),
    ...renderCoverageMap(input.summary),
    ...renderPreviousRun(input.summary),
    ...renderProfiles(input.summary, input.confirmed.concat(input.hypothesis)),
    ...renderMcpHygiene(input.summary.mcp),
    ...renderFindingsDetail(input.confirmed, input.hypothesis, input.trend, input.summary.cost, {
      ...(input.model ? { model: input.model } : {}),
    }),
  ]
}
