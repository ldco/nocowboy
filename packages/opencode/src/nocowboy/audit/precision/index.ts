/** False-positive containment: clean corpus, precision report, merge gate. */

export { CLEAN_CORPUS, type CorpusCase, type CorpusFile, type CorpusKind, type CorpusVerdict } from "./corpus"
export {
  buildPrecisionReport,
  renderPrecisionText,
  toPrecisionJson,
  type PrecisionReport,
  type RulePrecision,
  type RulePosture,
} from "./report"
export { scanCleanCorpus, scanCorpus, type CorpusFinding, type CorpusScan } from "./scan"
export { BLOCKING_RULE_POLICY, blockingPolicyFor, ruleLabel, type BlockingRuleSpec } from "./policy"
export { assertBlockingCoverage, PrecisionGateError } from "./registration"
export { containFindings, createRatchetGate } from "./containment"
