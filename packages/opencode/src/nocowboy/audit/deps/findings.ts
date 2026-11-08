/**
 * Finding construction for the dependency audit.
 *
 * The dependency audit writes the same `AuditFinding` contract as every other
 * detector: stable id, severity, confidence, evidence, repro. CVE and package
 * identity travel in evidence lines (`cve:`, `package:`) so the report can
 * render them without extending the contract.
 */

import { createFinding, type AuditFinding, type FindingSeverity } from "../finding"
import type { Dependency } from "./types"

export const DEPS_LANGUAGE = "dependency"
export const DEPS_RULE_VERSION = "1.0.0"

export const DEPS_RULE_IDS = {
  cve: "deps/cve",
  license: "deps/license",
  outdated: "deps/outdated",
  unused: "deps/unused",
  duplicate: "deps/duplicate",
  peerConflict: "deps/peer-conflict",
  lockfileIntegrity: "deps/lockfile-integrity",
  typosquat: "deps/typosquat",
  unverifiedSource: "deps/unverified-source",
  unpinnedImage: "deps/unpinned-image",
  unpinnedAction: "deps/unpinned-action",
} as const

export interface DependencyFindingInput {
  ruleId: string
  severity: FindingSeverity
  message: string
  path: string
  line?: number
  evidence: string[]
  symbol?: string
  repro?: string
}

export function dependencyFinding(input: DependencyFindingInput): AuditFinding {
  return createFinding({
    language: DEPS_LANGUAGE,
    ruleId: input.ruleId,
    ruleVersion: DEPS_RULE_VERSION,
    severity: input.severity,
    confidence: "confirmed",
    detector: "deterministic",
    path: input.path,
    line: input.line ?? 1,
    evidence: input.evidence,
    repro: input.repro ?? "nocowboy audit deps",
    message: input.message,
    ...(input.symbol ? { symbol: input.symbol } : {}),
  })
}

export function packageEvidence(dependency: Dependency): string {
  return `package: ${dependency.ecosystem}/${dependency.name}@${dependency.version}`
}
