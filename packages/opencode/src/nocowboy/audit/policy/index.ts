/**
 * Audit model policy.
 *
 * One policy resolves, for every audit domain: the detector and specialist
 * model, the independent verifier, the report model, the egress rule and the
 * spend budget. Configuration lives in `nocowboy.json`; model selection is
 * delegated to `NoCowboyModelAuthority`, so this module never invents a model.
 *
 * Pure modules are exported here. The production loader and live agent factory
 * live in `./live` and are imported only by the CLI and the report runner, so a
 * unit test of the policy starts no provider.
 */

export {
  capabilitiesFrom,
  staticCapabilities,
  NO_CAPABILITIES,
  type CapabilitySource,
  type ModelCapability,
  type Catalog,
  type CatalogModel,
  type ConfiguredModel,
  type ConfiguredProviders,
} from "./capability"
export { DEFAULT_AUDIT_DETECTOR_AGENT, DEFAULT_AUDIT_VERIFIER_AGENT, VISION_DOMAINS } from "./defaults"
export {
  resolveEgress,
  secretValuesFromEnv,
  type AuditEgressSettings,
  type EgressDecision,
  type EgressPolicy,
  type EgressTarget,
} from "./egress"
export { AuditBudget, AuditBudgetExceeded, validateBudget, type AuditBudgetLimits, type AuditBudgetSettings, type BudgetScope } from "./budget"
export { normalizeModel, modelVendor } from "./model-identity"
export { redactForEgress, type EgressRedaction } from "./redaction"
export { resolveAuditPolicy, policyCacheIdentity, type ResolvePolicyInput } from "./models"
export { createPolicySemanticAgent, AuditPolicyBlocked, type CreatePolicyAgentOptions, type PolicyAgentFactory } from "./router"
export { formatPolicySummary, renderPolicySection } from "./report"
export { auditPolicySettingsFromConfig, type AuditDomainSettings, type AuditPolicySettings } from "./settings"
export type {
  AuditDomainPolicy,
  AuditFallback,
  AuditModelRef,
  AuditPolicy,
  AuditPolicyConfig,
  AuditVerifierPolicy,
} from "./types"
export type { AuditDomainUsage, AuditModelIdentity, AuditPolicySummary } from "./report-types"
