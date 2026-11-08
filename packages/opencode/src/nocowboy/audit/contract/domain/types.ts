/**
 * Shared shapes for the API and database audit domains.
 *
 * Both domains are source-derived: an adapter reads a file and proves a fact,
 * and a rule turns that fact into a finding. The coverage table is part of the
 * result, never a footnote — a style or engine the audit has no adapter for is
 * reported as `unchecked`, a human-only check as `manual`, and neither is ever
 * rendered as a pass.
 */

import type { AuditFinding, FindingConfidence, FindingDetector, FindingSeverity } from "../../finding"

/** A file handed to an adapter. `root` is empty for in-memory corpora. */
export interface SourceFile {
  /** Repository-relative path with forward slashes. */
  path: string
  source: string
}

type CoverageStatus = "checked" | "empty" | "unchecked" | "manual"

/** One API style or database engine/ORM in the coverage table. */
export interface CoverageEntry {
  /** Stable id: an `ApiStyle` or a database adapter id. */
  id: string
  title: string
  status: CoverageStatus
  /** Files the adapter read for this entry. */
  files: number
  findings: number
  /** Why the entry is unchecked or manual. Absent when checked or empty. */
  reason?: string
}

/** A detected technology the audit has no adapter for. */
export interface UnsupportedSignal {
  id: string
  reason: string
  files: number
  examples: string[]
}

interface DomainCoverage {
  entries: CoverageEntry[]
  unsupported: UnsupportedSignal[]
  /** Files this domain inspected. */
  files: number
}

export interface DomainResult {
  findings: AuditFinding[]
  coverage: DomainCoverage
  /**
   * Rule ids that may block: each one is silent on its clean fixture, proven by
   * the domain test suite. A rule absent from this list is reported only.
   */
  blocking?: readonly string[]
}

/**
 * Registry descriptor for a domain rule, plus the domain-only flag that says
 * whether the clean fixture proves zero false positives. `blockingEligible` is
 * not a registry field: promotion to the shared merge gate is a separate,
 * evidence-backed step (`assertBlockingCoverage` in `precision/registration`).
 */
export interface DomainRuleDescriptor {
  language: string
  id: string
  version: string
  scope: string
  detector: FindingDetector
  autofixable: false
  /**
   * True only for a rule whose clean fixture produces no finding. The domain
   * test suite asserts this; the CLI gate refuses to treat any other rule as
   * blocking.
   */
  blockingEligible?: boolean
}

/** Registry shape: the descriptor without the domain-only flag. */
export function registryDescriptor(rule: DomainRuleDescriptor): Omit<DomainRuleDescriptor, "blockingEligible"> {
  const { blockingEligible: _blockingEligible, ...descriptor } = rule
  return descriptor
}
