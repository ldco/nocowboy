/**
 * Design, styles and visual-regression audit domain: rule ids, inputs and the
 * coverage ledger.
 *
 * The domain is source-derived and deterministic. It reads stylesheets and
 * markup from memory, proves a fact about a token/selection/declaration, and
 * turns that fact into the unified `AuditFinding`. A zone the pass cannot prove
 * is `unchecked` or `manual`, never `clean` — an absent dark theme or an absent
 * screenshot artifact is a named hole in the report, not a pass.
 *
 * Pure data and types: no filesystem, no detectors.
 */

import type { FindingDetector } from "../finding"
import type { SourceFile } from "../contract/domain/types"
import type { CssUsageCorpus } from "../rules/assets/detectors/css-project"

export type { SourceFile }

/** The design surfaces this pass knows how to reason about. */
const DESIGN_ZONE_IDS = [
  "tokens",
  "typography",
  "color-contrast",
  "themes",
  "semantic-colors",
  "interaction-states",
  "components",
  "breakpoints",
  "overflow",
  "z-index",
  "specificity",
  "cascade-layers",
  "dead-css",
  "visual-regression",
  "font-performance",
] as const

export type DesignZoneId = (typeof DESIGN_ZONE_IDS)[number]

export interface DesignZoneSpec {
  id: DesignZoneId
  title: string
  /** Automated rule ids that examine this zone. Empty for manual-only zones. */
  checks: readonly string[]
}

/** Own rule ids; the registry, detectors and report share one spelling. */
export const DESIGN_RULE_IDS = {
  tokenHardcodedRadius: "design/token/hardcoded-radius",
  tokenHardcodedShadow: "design/token/hardcoded-shadow",
  tokenHardcodedFont: "design/token/hardcoded-font",
  tokenDuplicate: "design/token/duplicate",
  tokenDrift: "design/token/drift",

  typographyHardcodedSize: "design/typography/hardcoded-size",
  typographyLineHeight: "design/typography/line-height",
  typographyLongMeasure: "design/typography/long-measure",
  typographyInconsistentScale: "design/typography/inconsistent-scale",

  colorContrast: "design/color/contrast",

  themeUnpairedForeground: "design/theme/unpaired-foreground",

  stateMissingFocusVisible: "design/state/missing-focus-visible",
  stateFocusOutlineRemoved: "design/state/focus-outline-removed",

  componentInconsistentVariant: "design/component/inconsistent-variant",

  layoutAdHocBreakpoint: "design/layout/ad-hoc-breakpoint",
  layoutRootOverflowHidden: "design/layout/root-overflow-hidden",
  layoutZIndexExtreme: "design/layout/z-index-extreme",
  layoutZIndexScale: "design/layout/z-index-scale",

  cssIdSelector: "design/css/id-selector",
  cssHighSpecificity: "design/css/high-specificity",
  cssDuplicateDeclaration: "design/css/duplicate-declaration",
  cssRedundantDeclaration: "design/css/redundant-declaration",
  cssEmptyRule: "design/css/empty-rule",
  cssImportantOutsideLayer: "design/css/important-outside-layer",

  visualRegression: "design/visual/regression",
} as const

/**
 * Detectors this domain reuses instead of duplicating. The ids are the
 * registered asset-domain spellings; the design test proves every one resolves
 * in the shipped registry and that the reused pass runs on the same sources.
 */
export const REUSED_DESIGN_RULE_IDS = {
  hardcodedColor: "asset/css-hardcoded-color",
  magicSpacing: "asset/css-magic-spacing",
  important: "asset/css-important",
  zIndex: "asset/css-z-index",
  unusedSelector: "asset/css-unused-selector",
  unusedToken: "asset/css-unused-token",
  undefinedToken: "asset/css-undefined-token",
} as const

export interface DesignRuleDefinition {
  id: string
  zone: DesignZoneId
  /** Registry language: `css` for stylesheet checks, `any` for artifact checks. */
  language: string
  /** What the rule inspects. */
  scope: string
  detector: FindingDetector
  /**
   * True only when the clean domain fixture produces no finding for this rule.
   * The domain test suite asserts it; promotion to the shared merge gate is a
   * separate, evidence-backed step.
   */
  blockingEligible?: boolean
}

/** One image artifact side. A missing side is an uncovered snapshot, not a pass. */
export interface SnapshotArtifact {
  /** Content digest; unequal digests prove the pixels changed. */
  digest: string
  width?: number
  height?: number
  /** Optional RGBA bytes; when both sides carry them the diff is computed here. */
  pixels?: Uint8Array
}

export interface VisualSnapshot {
  /** Stable snapshot id (`home`, `settings-dark`). */
  id: string
  /** Repository-relative artifact path, forward slashes. */
  path: string
  /** Baseline artifact; absent means there is nothing to compare against. */
  baseline?: SnapshotArtifact
  /** Current artifact; absent means the run produced no screenshot. */
  current?: SnapshotArtifact
  /** Precomputed pixel-difference ratio in `[0, 1]` from an external runner. */
  diffRatio?: number
}

export interface DesignInput {
  /** In-memory stylesheets, markup and source files. */
  files: readonly SourceFile[]
  /** Screenshot artifacts for the visual-regression zone. */
  snapshots?: readonly VisualSnapshot[]
  /** Restrict findings to these rule ids (targeted reruns and rule proof tests). */
  only?: readonly string[]
  /**
   * Usage corpus precomputed by the disk runner (`runDesignAudit`). Omitted
   * means the detector builds it from the non-stylesheet entries in `files`.
   */
  usage?: CssUsageCorpus
  /**
   * Whether any non-stylesheet source exists to prove selector/token usage.
   * Omitted means `files` carries at least one.
   */
  corpusAvailable?: boolean
}

export type DesignCoverageStatus = "checked" | "empty" | "unchecked" | "manual"

export interface DesignCoverageEntry {
  id: DesignZoneId
  title: string
  status: DesignCoverageStatus
  /** Files the zone examined. */
  files: number
  findings: number
  checks: readonly string[]
  /** Why the zone is unchecked, empty or manual. Absent when checked. */
  reason?: string
}

/** A snapshot the visual pass could not compare, named instead of dropped. */
export interface UncoveredVisual {
  id: string
  path: string
  reason: string
}

export interface DesignCoverage {
  entries: DesignCoverageEntry[]
  checked: readonly DesignZoneId[]
  unchecked: readonly DesignZoneId[]
  empty: readonly DesignZoneId[]
  /** Snapshot ids with at least one missing artifact. */
  uncoveredVisuals: readonly UncoveredVisual[]
  files: number
  findings: number
}

/** A stylesheet the disk runner could not read; never silently treated as clean. */
export interface DesignReadFailure {
  reason: "too-large" | "unreadable"
  files: number
  examples: readonly string[]
}

/** Files the shared asset scope policy kept out of the pass (fixture/generated/backlog). */
export interface DesignScopeExclusion {
  reason: "generated" | "fixture" | "backlog"
  files: number
  examples: readonly string[]
}

export interface DesignResult {
  findings: import("../finding").AuditFinding[]
  coverage: DesignCoverage
  /**
   * Domain rules advertised as FP=0 on the clean fixture. They are not shared
   * merge gates: the registry keeps them advisory until precision policy says
   * otherwise.
   */
  blocking: readonly string[]
  /** Stylesheets the filesystem runner could not read. Absent for in-memory input. */
  unread?: readonly DesignReadFailure[]
  /** Files excluded by the shared asset scope policy. Absent for in-memory input. */
  excluded?: readonly DesignScopeExclusion[]
}
