/**
 * Design, styles and visual-regression audit domain — public API.
 *
 * Three layers, one contract:
 * - `catalog.ts` — rule ids, registry descriptors and their zones;
 * - `detect.ts` — the pure detector over in-memory sources;
 * - `run.ts` — the filesystem adapter that feeds `detect`.
 *
 * A caller that already has sources uses `detect`; a full report uses
 * `runDesignAudit`, which never drops an unread stylesheet silently. Visual
 * artifacts come from the caller: the deterministic pass does not launch a
 * browser, so an absent screenshot is `unchecked`, not clean.
 */

export { detect } from "./detect"
export { runDesignAudit, type DesignAuditOptions } from "./run"
export {
  DESIGN_BLOCKING_CHECKS,
  DESIGN_OWN_RULE_IDS,
  DESIGN_RULE_IDS_ALL,
  DESIGN_RULES,
} from "./catalog"
export { parseCssFile, specificityOf, isStyleSheet } from "./parse"
export { buildDesignCoverage, DESIGN_ZONES, zoneForDesignRule } from "./coverage"
export { renderDesignSection } from "./report"
export { compareSnapshots, VISUAL_DIFF_THRESHOLD } from "./snapshots"
export { contrastRatio, parseColor, semanticTokenNames } from "./color"
export { collectTokens, resolveTokenMap } from "./tokens"
export {
  DESIGN_RULE_IDS,
  REUSED_DESIGN_RULE_IDS,
  type DesignCoverage,
  type DesignCoverageEntry,
  type DesignCoverageStatus,
  type DesignInput,
  type DesignReadFailure,
  type DesignResult,
  type DesignScopeExclusion,
  type DesignZoneId,
  type SnapshotArtifact,
  type SourceFile,
  type UncoveredVisual,
  type VisualSnapshot,
} from "./types"
export type { CssFile, CssRule, CssDeclaration, Specificity } from "./parse"
export type { ContrastStats, Rgba } from "./color"
export type { StateCoverage } from "./states"
export type { VisualCompareResult } from "./snapshots"
