/** 152-ФЗ compliance audit domain: catalog, checks, report section, semantic classes. */

export {
  LEGAL_CATEGORIES,
  LEGAL_DISCLAIMER,
  LEGAL_MANUAL_CONTROLS,
  LEGAL_REPRO,
  LEGAL_RULES,
  LEGAL_RULE_DESCRIPTORS,
  LEGAL_RULE_IDS,
  LEGAL_RULE_VERSION,
  legalRule,
  type LegalCategory,
  type LegalCategoryId,
  type LegalManualControl,
  type LegalRule,
  type LegalRuleId,
} from "./catalog"
export {
  consentControls,
  scanConsentGranularity,
  scanConsentPrechecked,
  scanConsentWithdrawal,
  scanCookieConsent,
  type ConsentControl,
} from "./consent"
export { scanPiiInLogs, scanSpecialCategoryConsent, piiSchemaHits, type PiiSchemaHit } from "./pii"
export { normalizePath, type LegalCheckOutput, type LegalFile } from "./patterns"
export {
  TRACKER_SPECS,
  isStorageConfig,
  scanCrossBorderTracker,
  scanForeignRegion,
  scanTlsDisabled,
  trackerHits,
  type TrackerHit,
  type TrackerSpec,
} from "./protection"
export { LEGAL_CODE_HEADING, LEGAL_MANUAL_HEADING, LEGAL_SECTION_HEADING, renderLegalSection } from "./report"
export {
  analyzeLegalFiles,
  attestationProblem,
  parseLegalAttestationText,
  parseLegalAttestations,
  runLegalAudit,
  type LegalAttestation,
  type LegalAuditOptions,
  type LegalCategoryReport,
  type LegalCheckCoverage,
  type LegalControlStatus,
  type LegalRejectedAttestation,
  type LegalResult,
  type LegalScanOptions,
} from "./scanner"
export { SEMANTIC_LEGAL_CLASSES, renderSemanticLegalSection } from "./semantic"
export { piiSignalPaths, policyDocHits, scanMarketingOptOut, scanPrivacyPolicyIncomplete, scanPrivacyPolicyMissing, type PolicyDoc } from "./transparency"
export { scanRetention, scanSubjectDelete, scanSubjectExport, subjectRouteHits, type SubjectRouteHit } from "./subject"
