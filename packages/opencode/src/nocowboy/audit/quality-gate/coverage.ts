/**
 * Corpus coverage: what the quality gate actually measured.
 *
 * A metric without a corpus is not a measurement. This module enumerates every
 * scope the release gate must be able to speak about and classifies each one:
 *
 *   - `covered` — the corpus has at least one clean and one defect case, so the
 *     derived FPSR/DER/ADR describe real detector behaviour;
 *   - `unchecked` — no corpus (or only half of one). An unchecked scope is
 *     never rendered as clean: the gate reports it as `incomplete` with the
 *     reason.
 *
 * Domains come from the routing registry plus the semantic corpus domains, so a
 * new domain cannot silently opt out of measurement. Packs come from the
 * catalogue: every `implemented: true` entry must be measurable, while a
 * declared-but-unimplemented framework is listed separately (it has no pack and
 * therefore no corpus by definition, and the stack report already renders it
 * `unchecked`).
 */

import { AUDIT_DOMAINS } from "../routing/domains"
import { SEMANTIC_DOMAINS } from "../semantic/corpus/corpus"
import type { SemanticCorpusRun, SemanticScopeStats } from "../semantic/corpus"
import { implementedStackIds } from "../stacks/catalog"
import type { SemanticCounters } from "../semantic/corpus/metrics"
import { stackCorpusMetrics, type StackCorpusMetrics, type StackCorpusReport } from "./stack-corpus"

export type CorpusScopeKind = "domain" | "stack" | "profile" | "overall"

export interface ScopeMetrics {
  precision: number | null
  recall: number | null
  fpsr: number | null
  der: number | null
  adr: number | null
}

export interface CorpusCoverageRow {
  kind: CorpusScopeKind
  /** Domain id, pack id, or profile/pillar name. */
  target: string
  cases: number
  cleanCases: number
  defectCases: number
  status: "covered" | "unchecked"
  /** Why the scope is not covered, or the corpus problems. Empty when sound. */
  reason: string
  /** Derived metrics; null when the corpus is empty. */
  metrics: ScopeMetrics | null
}

export interface CorpusCoverage {
  domains: CorpusCoverageRow[]
  stacks: CorpusCoverageRow[]
  profiles: CorpusCoverageRow[]
  /** Human-readable labels of unchecked scopes: `domain ui-ux: no clean corpus case`. */
  gaps: string[]
  /** Declared catalogue entries with no pack (not a gap, but not measurable). */
  unimplementedPacks: string[]
  ok: boolean
}

/**
 * Domains the gate must be able to measure: the agent routing domains (every
 * specialty a project audit can run) plus the semantic corpus domains (including
 * `logic`, which has no routing cell of its own).
 */
export const REQUIRED_CORPUS_DOMAINS: readonly string[] = [
  ...new Set<string>([...AUDIT_DOMAINS, ...SEMANTIC_DOMAINS]),
].sort()

function metricsOf(counters: SemanticCounters, cases: number): ScopeMetrics | null {
  return cases === 0 ? null : stackCorpusMetrics(counters)
}

function scopeReason(counts: { cleanCases: number; defectCases: number }): string | null {
  if (counts.cleanCases === 0 && counts.defectCases === 0) return "no corpus case"
  if (counts.cleanCases === 0) return "no clean corpus case"
  if (counts.defectCases === 0) return "no defect corpus case"
  return null
}

function domainRow(stats: SemanticScopeStats | undefined, target: string): CorpusCoverageRow {
  if (!stats) {
    return {
      kind: "domain",
      target,
      cases: 0,
      cleanCases: 0,
      defectCases: 0,
      status: "unchecked",
      reason: "no corpus case",
      metrics: null,
    }
  }
  const missing = scopeReason(stats)
  return {
    kind: "domain",
    target,
    cases: stats.cases,
    cleanCases: stats.cleanCases,
    defectCases: stats.defectCases,
    status: missing ? "unchecked" : "covered",
    reason: missing ?? "",
    metrics: metricsOf(stats, stats.cases),
  }
}

/** One row per required domain, using the counters of the corpus run. */
export function buildDomainCoverage(run: Pick<SemanticCorpusRun, "domains">): CorpusCoverageRow[] {
  const byTarget = new Map(run.domains.map((stats) => [stats.target, stats]))
  return REQUIRED_CORPUS_DOMAINS.map((target) => domainRow(byTarget.get(target), target))
}

/** One row per implemented StackPack; missing packs and empty corpora are gaps. */
export function buildStackPackCoverage(report: StackCorpusReport): CorpusCoverageRow[] {
  return report.packs.map((pack) => {
    const missing = scopeReason(pack)
    const reasons = missing ? [missing] : [...pack.problems]
    return {
      kind: "stack",
      target: pack.id,
      cases: pack.cases,
      cleanCases: pack.cleanCases,
      defectCases: pack.defectCases,
      status: missing || pack.problems.length > 0 ? "unchecked" : "covered",
      reason: reasons.join("; "),
      metrics: metricsOf(pack, pack.cases),
    }
  })
}

/** Stable gap label used by the gate, the text report and the trend file. */
export function coverageGapLabel(row: CorpusCoverageRow): string {
  return `${row.kind} ${row.target}: ${row.reason || "not measured"}`
}

export function coverageGaps(rows: readonly CorpusCoverageRow[]): string[] {
  return rows.filter((row) => row.status === "unchecked").map(coverageGapLabel)
}

/** Compose every scope into the coverage model the gate reports. */
export function buildCorpusCoverage(input: {
  run: SemanticCorpusRun
  stackCorpus: StackCorpusReport
  profiles: readonly CorpusCoverageRow[]
}): CorpusCoverage {
  const domains = buildDomainCoverage(input.run)
  const stacks = buildStackPackCoverage(input.stackCorpus)
  const profiles = [...input.profiles]
  const gaps = [...coverageGaps(domains), ...coverageGaps(stacks), ...coverageGaps(profiles)].sort()
  return {
    domains,
    stacks,
    profiles,
    gaps,
    unimplementedPacks: input.stackCorpus.unimplemented,
    ok: gaps.length === 0,
  }
}

/** Implemented packs the gate expects to measure; exported for the report. */
export function requiredStackPackIds(): string[] {
  return implementedStackIds()
}

export type { StackCorpusMetrics, StackCorpusReport }
