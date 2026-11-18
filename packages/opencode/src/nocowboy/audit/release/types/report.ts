// Per-detector and per-run summaries a report carries.

import type { AuditBaselineKind } from "../../baseline"
import type { ReleaseBudgetResult } from "../../baseline-notes"
import type { ShrinkReport } from "../../shrink-report"
import type { VerificationClassification } from "../../verify/verifier"
import type { SelfReexportCoverage, GRAPH_RULE_IDS } from "../../rules/graph"

export interface DetectorSummary {
  kind: AuditBaselineKind
  before: number
  after: number
  fixed: number
  new: number
  unseen: number
  budget?: ReleaseBudgetResult
  shrink: ShrinkReport
}

export interface AdversarialSummary {
  /** `false` when no attestation file was supplied. */
  supplied: boolean
  /** Confirmed findings in this audit run. */
  confirmedFindings: number
  /** Confirmed findings that received a recorded verdict. */
  attested: number
  /** Confirmed findings with no recorded verdict: the release risk. */
  unattested: number
  /** The confirmed findings behind `unattested`, so the report names them. */
  missing: Array<{ id: string; path: string; line: number; ruleId: string }>
  findings: number
  confirmed: number
  rejected: number
  unverified: number
  precision: number | null
  rejectedFindings: Array<{ id: string; path: string; line: number; reason: string }>
  /** confirmed / hypothesis / unchecked, the three outcomes the report must name. */
  classification: VerificationClassification
  note: string
}

/**
 * Deterministic cost measures. Wall-clock durations are deliberately absent:
 * they differ between two runs on the same input and would break the
 * byte-for-byte guarantee.
 */
export interface CostSummary {
  /** Source files the run examined. */
  targets: number
  /** Files the graph pass saw, when it ran. */
  graphFiles?: number
  /** Files with a structured AST, when the graph pass ran. */
  structuredFiles?: number
  /** Detector families compared against their baselines. */
  detectorFamilies: number
  /** Current baseline entries compared by the shrink section. */
  baselineEntries: number
  /** Clean-corpus cases evaluated by the precision pass. */
  precisionCases: number
  /** Findings in the report. */
  findings: number
  /** Agent cells that ran; 0 on a scan-only run. */
  agentCells: number
  /** Agent spend in USD; 0 on a scan-only run. */
  agentCostUsd: number
  /** Agent tokens, when the transport could measure them. */
  agentTokens?: number
  /** Cells served from the cache; these spent no tokens. */
  cacheHits: number
}

/** Paths of the machine-readable sidecars of a report. */
export interface AuditReportSidecars {
  json: string
  sarif: string
}

/**
 * Deterministic graph summary. `durationMs` is measured wall-clock and is
 * deliberately excluded: it would make two identical runs differ in the JSON
 * sidecar.
 */
export interface GraphReportSummary {
  findings: number
  files: number
  structuredFiles: number
  /** Accepted namespace self re-exports; coverage, not a defect. */
  selfReexports: SelfReexportCoverage
}
