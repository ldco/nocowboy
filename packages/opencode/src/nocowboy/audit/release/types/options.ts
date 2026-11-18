// Options and dependency seams of an audit report build.

import type { AuditWorkflowResult } from "../../workflow"
import type { PrecisionReport } from "../../precision"
import type { ReleaseQualityGate } from "../../quality-gate"
import type { PuppetMasterAuditResult } from "../../stacks/profiles/puppetmaster-types"
import type { AuditProof } from "../../sandbox/proof"
import type { DepsAuditReport } from "../../deps/report"
import type { DevopsAuditResult } from "../../rules/devops"
import type { PerfAuditResult } from "../../perf/index"
import type { AuditFinding } from "../../finding"
import type { GitText } from "../../markdown"
import type { AuditReportReview, AuditReportVariant } from "./data"

export interface AuditReportOptions {
  /** Repository root to audit. */
  root: string
  /** Artifact variant; defaults to `release`. */
  variant?: AuditReportVariant
  /** Aggregated reviewer verdicts for a completion artifact; never starts a review. */
  review?: AuditReportReview
  /** Release version; defaults to `packages/opencode/package.json`. */
  version?: string
  /** Deterministic generation date (`YYYY-MM-DD`); defaults to the last commit date. */
  date?: string
  /**
   * Git revision whose baselines are the "before" side of the shrink section.
   * Omitted means the working-tree baselines (fixed ids are then empty after a
   * prune, which is still honest).
   */
  baselineRef?: string
  /** Independent verifier attestations (adversarial verdicts), as JSON text. */
  attestations?: string
  /** 152-FZ legal attestations as JSON text (array or `{ "attestations": [...] }`). */
  legalAttestations?: string
  /** UI/UX manual-control attestations as JSON text (witness/date/reference per control). */
  uiAttestations?: string
  /**
   * Fail the build instead of only marking a confirmed finding that has no
   * independent verdict. The release path leaves this off and relies on the
   * explicit report section; a release that demands full coverage turns it on.
   */
  requireVerdicts?: boolean
  /** Artifact path; defaults per variant (`docs/releases/...` or `docs/audit/...`). */
  output?: string
  /** Write the artifact; defaults to true. `false` returns the markdown only. */
  write?: boolean
  /**
   * Override the reproduce command in the artifact. The audit-button path
   * writes this report to docs/audit/<date>-audit.md and must name its own
   * entry point instead of the release script.
   */
  command?: string
  /**
   * Write the JSON and SARIF sidecars next to the markdown artifact. Defaults
   * to true for the `full` variant: the on-demand report is the publishable
   * artifact. The release variant keeps its historical single-file behaviour.
   */
  sidecars?: boolean
  /** Pre-computed dependency audit; its section is rendered when supplied. */
  deps?: DepsAuditReport
  /** Pre-computed devops analysis; the full audit runs it by default. */
  devops?: DevopsAuditResult
  /** Pre-computed performance analysis; the full audit runs it by default. */
  performance?: PerfAuditResult
  /** Pre-computed PuppetMaster audit; omitted means the builder runs the static profile. */
  puppetMaster?: PuppetMasterAuditResult
  /** Audit sandbox/trust-boundary proof; its section renders when supplied. */
  sandbox?: AuditProof
  /** Opt-in: run the PM4 profile (static + native gates) and render its section. */
  puppetmaster?: boolean
  nativeGates?: boolean
}

/** Compatibility name for the release-only option set. */
export type ReleaseReportOptions = Omit<AuditReportOptions, "variant">

export interface ReleaseReportDeps {
  runWorkflow?: (options: { root: string }) => Promise<AuditWorkflowResult>
  precision?: () => Promise<PrecisionReport>
  /** Test/embedding seam for the PM4 profile; gates run only when `runGates` is true. */
  runPuppetMaster?: (options: { root: string; runGates: boolean }) => Promise<PuppetMasterAuditResult | undefined>
  readText?: (path: string) => string
  gitText?: GitText
  now?: Date
  /**
   * Self-audit quality gate seam. The release artifact always carries the
   * measurement; tests inject a fixture verdict instead of running the corpus.
   */
  qualityGate?: (input: { root: string; confirmedFindings: readonly AuditFinding[] }) => Promise<ReleaseQualityGate>
}
