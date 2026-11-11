/** RISE architecture domain: universal checks, artifact profiles and report. */

export * from "./types"
export * from "./catalog"
export {
  analyzeArtifactProfiles,
  analyzeRiseFiles,
  runArtifactProfiles,
  runRiseAudit,
  type ArtifactProfileAudit,
} from "./scan"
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
