/**
 * Stable entry point for the audit quality gate.
 *
 * The implementation lives in this directory (`core.ts` and its siblings); this
 * barrel exists because the roadmap verify directive and external callers
 * address the gate by a directory (`audit/quality-gate/`), and a path that only
 * sometimes exists is a false "file missing" failure in the release audit.
 * Re-exports only — no logic.
 */

/** Release quality gate: coverage, targets, trend, evidence invariant. */

export {
  DEFAULT_QUALITY_TARGETS,
  evaluateQualityGate,
  parseQualityTargets,
  renderQualityGate,
  toQualityGateJson,
  type QualityTargets,
} from "./core"
export {
  measureStackCorpus,
  measureStackPack,
  stackCorpusMetrics,
  type StackCorpusMetrics,
  type StackCorpusOptions,
  type StackCorpusReport,
} from "./stack-corpus"
export {
  REQUIRED_CORPUS_DOMAINS,
  buildCorpusCoverage,
  buildDomainCoverage,
  buildStackPackCoverage,
  coverageGapLabel,
  coverageGaps,
  requiredStackPackIds,
  type CorpusCoverage,
  type CorpusCoverageRow,
  type CorpusScopeKind,
  type ScopeMetrics,
} from "./coverage"
export { MOBILE_STACK_IDS } from "../stacks/types"
export {
  RUST_GUI_CORPUS_PACKS,
  PM4_CORPUS_STACK,
  buildProfileCoverage,
  type ArtifactMeasurement,
  type ProfileCoverageResult,
  type ProfileGateCoverage,
} from "./profiles"
export {
  DEFAULT_QUALITY_BASELINE_PATH,
  QualityBaselineError,
  compareQualityBaseline,
  createFileQualityBaselineStore,
  createMemoryQualityBaselineStore,
  parseQualityBaseline,
  qualityBaselineId,
  qualityBaselinePath,
  recordQualityBaseline,
  serializeQualityBaseline,
  type BaselineScopeKind,
  type QualityBaselineComparison,
  type QualityBaselineRecord,
  type QualityBaselineScope,
  type QualityBaselineStore,
  type QualityBaselineUpdate,
  type QualityRegression,
  type QualityRegressionMetric,
} from "./baseline"
export {
  EvidenceInvariantError,
  assertEvidenceInvariant,
  evidenceViolations,
  type EvidenceViolation,
} from "./evidence"
export {
  createQualityRecord,
  evaluateReleaseQualityGate,
  renderReleaseQualityGate,
  toReleaseQualityGateJson,
  type ReleaseGateInput,
  type ReleaseGateStatus,
  type ReleaseQualityGate,
} from "./release"
export { buildSelfAuditGate, selfAuditCorpusRun, selfAuditStackCorpus, type SelfAuditOptions } from "./self-audit"
