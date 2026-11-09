/**
 * Audit sandbox and trust boundary.
 *
 * Five pure contracts used by an audit run before a model sees anything:
 *
 *   - permissions.ts — the read-only audit ruleset and its structural check;
 *   - profile.ts — env scrub / egress / Docker / waiver resolved for an audit
 *     (read-only source, temp repro space, timeouts);
 *   - injection.ts — audited content is data; instruction-shaped lines become
 *     findings, not actions;
 *   - redaction.ts — secrets removed before the model and before the log;
 *   - proof.ts — the report section that records what actually ran.
 */

export {
  AUDIT_AGENT_NAME,
  assertAuditPermission,
  auditBashRules,
  auditPermission,
  auditPermissionAction,
  summarizeAuditPermission,
  validateAuditPermission,
  type AuditPermissionSummary,
} from "./permissions"
export {
  AUDIT_DOCKER_WORKDIR,
  MAX_AUDIT_COMMAND_TIMEOUT_MS,
  MAX_AUDIT_OUTPUT_CHARS,
  auditDockerRunArgs,
  auditSandboxLimits,
  auditSandboxSettingsFromConfig,
  resolveAuditSandbox,
  type AuditSandboxDecision,
  type AuditSandboxLimits,
  type AuditSandboxProfile,
  type AuditSandboxSettings,
  type AuditTempSpace,
  type ResolveAuditSandboxInput,
} from "./profile"
export {
  INJECTION_RULE_ID,
  INJECTION_RULE_VERSION,
  TRUST_BOUNDARY_HEADING,
  TRUST_BOUNDARY_NOTICE,
  classifyInstruction,
  neutralizeUntrusted,
  scanContextForInjection,
  scanUntrustedText,
  type InjectionPattern,
  type ScanUntrustedInput,
} from "./injection"
export {
  REDACTED_VALUE,
  collectSecretValues,
  redactForLog,
  redactForModel,
  redactReproText,
  type TextRedaction,
} from "./redaction"
export {
  AuditProofError,
  buildAuditProof,
  renderAuditProof,
  type AuditProof,
  type AuditProofAttestation,
  type AuditProofModel,
  type AuditReproProof,
  type BuildAuditProofInput,
} from "./proof"
