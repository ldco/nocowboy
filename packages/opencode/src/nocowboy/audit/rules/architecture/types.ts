/**
 * RISE architecture contract — tool-agnostic vocabulary.
 *
 * RISE is a contract over *properties*, not over web security. The letters are
 * the properties every artifact must hold whether it is a website, a CLI/TUI, a
 * service, a library, a desktop app, a mobile app or a data/ML pipeline.
 * Artifact-specific rules live in profiles (`audit/stacks/profiles/`), never in
 * the pillar definitions, so web-specific checks (CSRF, CSP, cookies) are never
 * presented as universal.
 *
 * Every pillar names the checks that implement it and the corpus cases that
 * prove them. A pillar without a check is not expressible: the type requires
 * both lists, and the test suite refuses a pillar whose rules have no corpus.
 *
 * Pure: no filesystem, no engine.
 */

import type { AuditFinding } from "../../finding"
import type { StackPackCoverage } from "../../stacks/types"

/** Ordered pillar ids: R, I, S, E, then the three architecture laws. */
export const RISE_PILLAR_IDS = ["R", "I", "S", "E", "KISS", "ZERO-BC", "SOLID"] as const
export type RisePillarId = (typeof RISE_PILLAR_IDS)[number]

/**
 * When a check executes. `in-memory` checks run on any file set the scan is
 * given; `project` checks need the repository root (graph, duplication,
 * dependency and contract audits) and are reported `unchecked` when only
 * in-memory files are available.
 */
export type RiseCheckMode = "in-memory" | "project"

export interface RiseCheck {
  /** Registry rule id the check emits or delegates to. */
  ruleId: string
  /**
   * `rise` when this domain implements the detector, `reused` when a shipped
   * detector already owns it. A reused check is referenced, never reimplemented.
   */
  source: "reused" | "rise"
  mode: RiseCheckMode
  /** One line: what a violation means. */
  summary: string
}

/** A check that is deliberately excluded from the deterministic contract. */
export interface RiseExclusion {
  check: string
  reason: string
}

export interface RisePillar {
  id: RisePillarId
  title: string
  /** Tool-agnostic definition of the property. */
  definition: string
  checks: readonly RiseCheck[]
  /** Clean or defect corpus case ids in `precision/corpus/rise/`. */
  corpus: readonly string[]
  /** Checks consciously not enforced deterministically, with the reason. */
  excluded?: readonly RiseExclusion[]
}

export type RiseCoverageStatus = "checked" | "empty" | "unchecked"

export interface RisePillarCoverage {
  id: RisePillarId
  title: string
  status: RiseCoverageStatus
  findings: number
  /** Rule ids of this pillar that executed. */
  ranChecks: readonly string[]
  checks: readonly string[]
  corpus: readonly string[]
  /** Why a pillar is `empty` or `unchecked`; absent when `checked`. */
  reason?: string
}

export type RiseProfileId =
  | "web"
  | "puppetmaster"
  | "cli"
  | "mcp"
  | "library"
  | "desktop"
  | "mobile"
  | "data"
  | "embedded"

export interface RiseProfileCoverage {
  id: RiseProfileId
  title: string
  status: RiseCoverageStatus
  files: number
  findings: number
  /** Rule ids of this profile that executed. Empty for a scaffold. */
  ranChecks: readonly string[]
  checks: readonly string[]
  /** Why a profile is `unchecked`; never omitted for a scaffold. */
  reason?: string
}

export interface RiseAnalysis {
  findings: AuditFinding[]
  pillars: RisePillarCoverage[]
  profiles: RiseProfileCoverage[]
  /** Stack packs detected and run in this file set; empty is explicit. */
  stacks: StackPackCoverage[]
  /** Source files the universal checks inspected. */
  files: number
}
