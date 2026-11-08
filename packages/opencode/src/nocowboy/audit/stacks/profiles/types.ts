/**
 * Artifact profile contract.
 *
 * A profile instantiates the RISE pillars for one kind of artifact: a web app
 * gets CSRF/CSP/cookie checks, a CLI gets escape-injection/argv-secret checks, an
 * MCP service gets tool-schema/permission checks. A profile check is therefore
 * never universal — the report keeps it in the profile section, and the contract
 * test refuses a profile rule id in a universal pillar.
 *
 * A scaffold profile declares `implemented: false`: it is detected honestly and
 * reported `unchecked`, never rendered as compliant.
 */

import type { AuditFinding } from "../../finding"
import type { SourceFile } from "../../contract/domain/types"
import type { RisePillarId, RiseProfileId } from "../../rules/architecture/types"

export interface ProfileCheck {
  /** Registry rule id the check emits or delegates to. */
  ruleId: string
  /** The universal property this profile instantiates. */
  pillar: RisePillarId
  source: "reused" | "rise"
  summary: string
}

export interface ProfileDetection {
  detected: boolean
  /** Why the profile was detected (framework dependency, config file, marker). */
  evidence: readonly string[]
}

export interface ProfileScanResult {
  findings: AuditFinding[]
  /** Files the profile adapter read. */
  files: number
  /** Rule ids that actually executed. Empty for a scaffold. */
  ranChecks: readonly string[]
}

export interface ProfileDefinition {
  id: RiseProfileId
  title: string
  /** Which pillar(s) this profile instantiates for the artifact kind. */
  instantiates: string
  implemented: boolean
  /** Required for a scaffold; printed verbatim in the report. */
  scaffoldReason?: string
  checks: readonly ProfileCheck[]
  detect(files: readonly SourceFile[]): ProfileDetection
  /**
   * Run the profile checks. A scaffold returns an empty result and no ran
   * checks; the caller reports it `unchecked` from `implemented`.
   */
  scan(files: readonly SourceFile[]): ProfileScanResult
}

export type { SourceFile }
