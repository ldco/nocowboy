/**
 * Shared shapes for the non-code asset scope.
 *
 * The catalog imports these, the detectors produce `AuditFinding`s, and the
 * scan returns a coverage table. Keeping the types in one module lets the
 * catalog stay data-only and the detectors stay source transforms.
 */

import type { AuditFinding } from "../../finding"

/** A path matcher. Extensions/path prefixes constrain; name forms are ORed. */
export interface AssetMatchSpec {
  /** Lowercase extensions without the dot (`css`, `yaml`, `service`). */
  extensions?: readonly string[]
  /** Exact lowercase basenames (`dockerfile`, `gemfile`, `chart.yaml`). */
  basenames?: readonly string[]
  /** Lowercase basename prefixes (`next.config.`, `vite.config.`). */
  basenamePrefixes?: readonly string[]
  /** Lowercase basename suffixes (`csproj`, `.csproj`). */
  basenameSuffixes?: readonly string[]
  /** Directory segments anywhere in the path (`nginx`, `charts`, `k8s`). */
  segments?: readonly string[]
  /** Repository-relative path prefixes (`.github/workflows/`). */
  pathPrefixes?: readonly string[]
}

export interface AssetTypeSpec {
  /** Stable type id used in coverage and the docs table. */
  id: string
  title: string
  /** Canonical audit language id for findings of this type. */
  language: string
  /** Stable detector rule ids the type runs. Never empty. */
  detectors: readonly string[]
  match: AssetMatchSpec
  /** Repository-relative fixture directories proving the type. */
  fixture: { bad: string; good: string }
}

export interface AssetAuditOptions {
  root: string
  /** Explicit file list (tests, diff scope); defaults to the whole asset tree. */
  files?: readonly string[]
  /** Canonical language filter (`css`, `sql`, `infra`, …). */
  language?: string
  /** Restrict the scan to these type ids (tests). */
  types?: readonly string[]
}

export type AssetCoverageStatus = "checked" | "empty" | "unchecked"

export interface AssetTypeCoverage {
  type: string
  title: string
  language: string
  status: AssetCoverageStatus
  files: number
  findings: number
  detectors: readonly string[]
  /** Why a non-empty type is not fully checked. */
  reason?: string
}

export interface AssetUnchecked {
  /** Type id, or the extension for a candidate that no type claims. */
  id: string
  language: string
  reason: "no-detector" | "too-large" | "unreadable" | "generated" | "fixture" | "backlog"
  files: number
  examples: readonly string[]
}

export interface StackSignal {
  stack: string
  manifest: string
}

export interface AssetAuditResult {
  findings: AuditFinding[]
  /** Candidate asset files in scope (typed + unchecked). */
  files: number
  types: AssetTypeCoverage[]
  unchecked: AssetUnchecked[]
  stackSignals: StackSignal[]
  durationMs: number
}
