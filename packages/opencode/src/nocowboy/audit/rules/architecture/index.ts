/** RISE architecture domain: universal checks, artifact profiles and report. */

export * from "./types"
export * from "./catalog"
export { analyzeRiseFiles, runRiseAudit } from "./scan"
export { renderRiseSection, renderRiseSummary } from "./report"
export {
  bcAliasFindings,
  configAsDataFindings,
  findBcAliases,
  findConfigAsData,
  findLayoutWaste,
  findNonIdempotentRetries,
  findUndeclaredDependencies,
  isRiseSourcePath,
  layoutWasteFindings,
  nonIdempotentRetryFindings,
  undeclaredDependencyFindings,
} from "./detectors"
