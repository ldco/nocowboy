/** Semantic corpus: fixtures, run, metrics, promotion gate and persisted trend. */

export {
  NOCOWBOY_PROFILES,
  RISE_TAGS,
  SEMANTIC_CORPUS,
  SEMANTIC_DOMAINS,
  expectedClaimSet,
  parseSemanticCorpus,
  type NocowboyProfile,
  type RiseTag,
  type SemanticCorpusCase,
  type SemanticCorpusFile,
  type SemanticCorpusProfile,
  type SemanticCorpusVerdict,
  type SemanticDomain,
} from "./corpus"
export {
  createCompletedReproRunner,
  createCorpusLanguagePack,
  createCorpusVerifier,
  createReferenceSemanticAgent,
  loadCorpusLanguagePacks,
  runSemanticCorpus,
  type SemanticCaseResult,
  type SemanticCorpusRun,
  type SemanticCorpusRunOptions,
  type SemanticGateRunInput,
  type SemanticGateRunOutput,
  type SemanticGateRunner,
  type SemanticNativeGateResult,
} from "./run"
export {
  compareSemanticTrend,
  createSemanticTrendRecord,
  deriveSemanticMetrics,
  evaluatePromotion,
  metricValues,
  promoteScope,
  promotionSummary,
  semanticTrendId,
  type PromotionDecision,
  type SemanticCaseCounts,
  type SemanticCounters,
  type SemanticCorpusReport,
  type SemanticPromotionKind,
  type SemanticScopeStats,
  type SemanticTrendComparison,
  type SemanticTrendRecord,
} from "./metrics"
export {
  DEFAULT_SEMANTIC_TREND_PATH,
  SemanticCorpusTrend,
  SemanticTrendError,
  createFileSemanticTrendStore,
  createMemorySemanticTrendStore,
  parseSemanticTrend,
  semanticTrendPath,
  serializeSemanticTrend,
  type SemanticTrendStore,
  type SemanticTrendUpdate,
} from "./trend"
export { renderSemanticCorpusText, toSemanticCorpusJson } from "./render"
export {
  runSemanticCorpusCommand,
  type SemanticCorpusCommandArgs,
  type SemanticCorpusCommandIO,
} from "./cli"
