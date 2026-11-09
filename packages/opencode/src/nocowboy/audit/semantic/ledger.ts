/**
 * Coverage ledger for semantic subsystem runs.
 *
 * A semantic audit is per-subsystem and language-aware, so the report must say
 * which subsystems were actually examined and which were left out. Unchecked is
 * a first-class outcome: an `unknown` language, a language without a pack, or a
 * failed agent run is a visible hole, never a silent `clean`.
 *
 * Pure: the ledger only aggregates completed run results.
 */

import type { SemanticRunResult } from "./runner"

type SemanticCoverageStatus = "checked" | "unchecked"

interface SemanticCoverageEntry {
  subsystem: string
  language: string
  /** Routing cell this entry belongs to, when the run was routed. */
  cell?: string
  /** Specialist domain, when the run was routed. */
  domain?: string
  status: SemanticCoverageStatus
  /** Why an unchecked subsystem was skipped; empty when checked. */
  reason: string
  findings: number
  rejected: number
}

export interface SemanticCoverage {
  entries: SemanticCoverageEntry[]
  /** Subsystems with a completed agent run, sorted. */
  checked: string[]
  /** Subsystems left out, sorted. */
  unchecked: string[]
  findings: number
  rejected: number
}

export function coverageEntry(result: SemanticRunResult): SemanticCoverageEntry {
  return {
    subsystem: result.subsystem,
    language: result.language,
    ...(result.cell ? { cell: result.cell } : {}),
    ...(result.domain ? { domain: result.domain } : {}),
    status: result.checked ? "checked" : "unchecked",
    reason: result.reason,
    findings: result.findings.length,
    rejected: result.rejected.length,
  }
}

/** Aggregate coverage entries. A later run of a subsystem replaces the earlier one. */
function aggregate(entries: Iterable<SemanticCoverageEntry>): SemanticCoverage {
  const bySubsystem = new Map<string, SemanticCoverageEntry>()
  for (const entry of entries) bySubsystem.set(entry.cell ?? entry.subsystem, entry)
  const sorted = [...bySubsystem.values()].sort(
    (left, right) =>
      left.subsystem.localeCompare(right.subsystem) || (left.domain ?? "").localeCompare(right.domain ?? ""),
  )
  return {
    entries: sorted,
    checked: sorted.filter((entry) => entry.status === "checked").map((entry) => entry.subsystem),
    unchecked: sorted.filter((entry) => entry.status === "unchecked").map((entry) => entry.subsystem),
    findings: sorted.reduce((sum, entry) => sum + entry.findings, 0),
    rejected: sorted.reduce((sum, entry) => sum + entry.rejected, 0),
  }
}

/** Aggregate run results into coverage. */
export function buildSemanticCoverage(results: readonly SemanticRunResult[]): SemanticCoverage {
  return aggregate(results.map(coverageEntry))
}

/**
 * Incremental ledger: record each subsystem as it finishes and read coverage at
 * any point. Recording the same subsystem twice replaces its entry, so a retry
 * cannot leave two coverage rows for one zone.
 */
export class SemanticCoverageLedger {
  private readonly entries = new Map<string, SemanticCoverageEntry>()

  record(result: SemanticRunResult): this {
    this.entries.set(result.subsystem, coverageEntry(result))
    return this
  }

  coverage(): SemanticCoverage {
    return aggregate(this.entries.values())
  }

  render(): string {
    return renderSemanticCoverage(this.coverage())
  }
}

/** Text block: checked and unchecked subsystems are always both named. */
export function renderSemanticCoverage(coverage: SemanticCoverage): string {
  const lines: string[] = []
  lines.push(
    `semantic coverage: ${coverage.entries.length} subsystem(s) — ${coverage.checked.length} checked, ${coverage.unchecked.length} unchecked`,
  )
  lines.push("checked:")
  if (coverage.entries.filter((entry) => entry.status === "checked").length === 0) {
    lines.push("  none")
  } else {
    for (const entry of coverage.entries) {
      if (entry.status !== "checked") continue
      const result = entry.findings === 0 ? "clean" : `${entry.findings} finding(s)`
      const rejected = entry.rejected > 0 ? `, ${entry.rejected} rejected` : ""
      lines.push(`  ${entry.subsystem} (${entry.language}): ${result}${rejected}`)
    }
  }
  lines.push("unchecked:")
  if (coverage.entries.filter((entry) => entry.status === "unchecked").length === 0) {
    lines.push("  none")
  } else {
    for (const entry of coverage.entries) {
      if (entry.status !== "unchecked") continue
      lines.push(`  ${entry.subsystem} (${entry.language}): ${entry.reason || "not run"}`)
    }
  }
  return lines.join("\n")
}
