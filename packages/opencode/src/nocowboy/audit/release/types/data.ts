// The assembled report data: one run, everything the renderer reads.

import type { AuditFinding } from "../../finding"
import type { AuditWorkflowResult } from "../../workflow"
import type { PrecisionReport } from "../../precision"
import type { CodeQualityReport } from "../../rules/code-quality-report"
import type { SecurityReport } from "../../rules/security"
import type { LegalResult } from "../../legal/scanner"
import type { DesignResult } from "../../design/types"
import type { UiResult } from "../../ui/scanner"
import type { AuditPolicySummary } from "../../policy/report-types"
import type { DepsAuditReport } from "../../deps/report"
import type { DevopsAuditResult } from "../../rules/devops"
import type { PerfAuditResult } from "../../perf/index"
import type { PuppetMasterAuditResult } from "../../stacks/profiles/puppetmaster-types"
import type { NoCowboyProfileResult } from "../../stacks/profiles/nocowboy"
import type { StackPackCoverage } from "../../stacks/types"
import type { RustGuiTargetRow } from "../../stacks/packs/rust-gui"
import type { AuditProof } from "../../sandbox/proof"
import type { ReleaseQualityGate } from "../../quality-gate"
import type { MarketSummary, MarketMcpReport } from "../../market-report"
import type { ApiAuditResult } from "../../contract/api"
import type { DatabaseAuditResult } from "../../rules/database"
import type {
  AdversarialSummary,
  AuditReportSidecars,
  CostSummary,
  DetectorSummary,
  GraphReportSummary,
} from "./report"

export type AuditReportVariant = "release" | "full" | "completion"

/** The reviewer-verdict aggregate a completion artifact carries. */
export type AuditReportReview = NonNullable<AuditReportData["review"]>

export interface AuditReportData {
  variant: AuditReportVariant
  /** Human layer name; a 0-LLM completion artifact never calls itself an audit. */
  layer: "release" | "project-audit" | "completion-audit"
  version: string
  date: string
  mode: "full"
  baselineRef?: string
  findings: number
  confirmed: AuditFinding[]
  hypothesis: AuditFinding[]
  unchecked: AuditWorkflowResult["sections"]["unchecked"]
  graph?: GraphReportSummary
  detectors: DetectorSummary[]
  /** Code-quality domain section; absent when the workflow did not run it. */
  codeQuality?: CodeQualityReport
  /** Security domain section; absent when the workflow did not run it. */
  security?: SecurityReport
  /** 152-ФЗ legal section; absent when the workflow did not run it. */
  legal?: LegalResult
  /** Design/styles section; absent when the workflow did not run it. */
  design?: DesignResult
  /** UI/UX and accessibility section; absent when the workflow did not run it. */
  ui?: UiResult
  precision: PrecisionReport
  adversarial: AdversarialSummary
  /** Agent audit outcomes; absent on a scan-only completion artifact. */
  agent?: {
    model?: string
    calls?: number
    tokens?: number
    costUsd: number
    elapsedMs: number
    cacheHits: number
    checked: number
    unchecked: number
    findings: number
    byDomain: Array<{ domain: string; findings: number; confirmed: number }>
    /** Model policy identity and per-domain spend, when the agent reported it. */
    policy?: AuditPolicySummary
  }
  /** Requirement coverage: mapped code, scan-only docs/config, unchecked anchors. */
  requirements?: {
    total: number
    mapped: number
    scan: number
    unchecked: number
    rows: Array<{
      id: string
      source: string
      status: string
      subsystems: string[]
      files: string[]
      reason: string
    }>
  }
  /** Routing matrix and which cells actually ran. */
  routing?: {
    cells: number
    checked: number
    unchecked: number
    rows: Array<{ cell: string; files: number; status: "checked" | "unchecked" }>
  }
  /**
   * Recorded reviewer verdicts aggregated by a completion audit. A completion
   * audit never starts a review; it only reads what the run already recorded.
   */
  review?: {
    run: string
    verdicts: number
    approved: number
    rejected: number
    confirmed: number
    escaped: number
    precision: number | null
    belowThreshold: boolean
  }
  cost: CostSummary
  /** The command that reproduces this exact artifact. */
  command: string
  /** Supply-chain dependency audit, when one was supplied by the caller. */
  deps?: DepsAuditReport
  /** Devops domain (tool detection + adapters); absent when the scan did not run. */
  devops?: DevopsAuditResult
  /** Performance domain (budgets, trend, artifact-proven measurements). */
  performance?: PerfAuditResult
  /** PuppetMaster 4 profile; absent for a non-PM4 tree. */
  puppetMaster?: PuppetMasterAuditResult
  /** NoCowboy project profile: the harness's own artifact composition and gates. */
  nocowboy?: NoCowboyProfileResult
  /** Detected StackPacks and the unchecked framework holes. */
  stacks?: readonly StackPackCoverage[]
  /** Rust GUI packaging status per target; absent when no Rust GUI stack was detected. */
  rustGui?: readonly RustGuiTargetRow[]
  /** Audit sandbox and trust-boundary proof, when supplied. */
  sandbox?: AuditProof
  /** Release quality gate measured on this tree (the audit's self-audit). */
  qualityGate?: ReleaseQualityGate
  market?: MarketSummary
  api?: ApiAuditResult
  database?: DatabaseAuditResult
  mcp?: MarketMcpReport
  baselineIds?: string[]
}

export interface AuditReportResult extends AuditReportData {
  path: string
  markdown: string
  sidecars?: AuditReportSidecars
}
