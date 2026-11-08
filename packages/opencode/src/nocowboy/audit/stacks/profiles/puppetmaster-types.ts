/**
 * PuppetMaster 4 profile result shapes.
 *
 * Kept in their own module so the report and the entrypoint can both name them
 * without an import cycle (`entrypoint -> report -> entrypoint`).
 */

import type { AuditFinding } from "../../finding"
import type { ProfileDetection } from "./types"
import type { CapacitorReport } from "./puppetmaster-capacitor"
import type { PuppetMasterGateReport } from "./puppetmaster-gates"
import type { PuppetMasterRulebookReport, StackPack } from "./puppetmaster-stacks"

export interface PuppetMasterStaticAnalysis {
  findings: AuditFinding[]
  files: number
  ranChecks: readonly string[]
  capacitor: CapacitorReport
  stacks: readonly StackPack[]
  rulebook: PuppetMasterRulebookReport
}

export interface PuppetMasterAuditResult {
  detection: ProfileDetection
  static: PuppetMasterStaticAnalysis
  gates: PuppetMasterGateReport
  findings: AuditFinding[]
}

export interface AuditPuppetMasterOptions {
  root: string
  files: readonly import("../../contract/domain/source").SourceFile[]
  runner?: import("./puppetmaster-gates").PuppetMasterGateRunner
  signal?: AbortSignal
  /** Hard deadline per gate; defaults to 15 minutes. */
  timeoutMs?: number
}
