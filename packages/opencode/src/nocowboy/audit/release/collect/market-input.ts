// Shared market-row vocabulary: the source record, counters and the row shape.

import type { AuditFinding } from "../../finding"
import type { MarketDomainId, MarketDomainInput } from "../../market-report"
import type { ApiAuditResult } from "../../contract/api"
import type { DatabaseAuditResult } from "../../rules/database"
import type { DepsAuditReport } from "../../deps/report"
import type { DevopsAuditResult } from "../../rules/devops"
import type { PerfAuditResult } from "../../perf/index"
import type { CodeQualityReport } from "../../rules/code-quality-report"
import type { SecurityReport } from "../../rules/security"
import type { LegalResult } from "../../legal/scanner"
import type { DesignResult } from "../../design/types"
import type { UiResult } from "../../ui/scanner"

export interface MarketDomainSources {
  ui?: UiResult
  design?: DesignResult
  security?: SecurityReport
  legal?: LegalResult
  api?: ApiAuditResult
  database?: DatabaseAuditResult
  devops?: DevopsAuditResult
  deps?: DepsAuditReport
  performance?: PerfAuditResult
  codeQuality?: CodeQualityReport
  failures: Partial<Record<MarketDomainId, string>>
}

export function confirmedCount(findings: readonly AuditFinding[]): number {
  return findings.filter((finding) => finding.confidence === "confirmed").length
}

export function holeCount(entries: ReadonlyArray<{ status: string }>, extra = 0): number {
  return entries.filter((entry) => entry.status === "unchecked" || entry.status === "manual").length + extra
}

export function domainInput(
  id: MarketDomainId,
  section: string | undefined,
  row: {
    files: number | null
    findings: number
    confirmed: number
    holes: number
  },
  failures: Partial<Record<MarketDomainId, string>>,
): MarketDomainInput {
  if (!section) {
    return {
      id,
      files: null,
      findings: 0,
      confirmed: 0,
      reason: failures[id] ?? "the domain section did not run in this audit variant",
    }
  }
  return {
    id,
    section,
    files: row.files,
    findings: row.findings,
    confirmed: row.confirmed,
    holes: row.holes,
  }
}
