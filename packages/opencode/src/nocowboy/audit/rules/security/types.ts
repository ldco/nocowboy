/**
 * Web-security audit domain: categories, rule ids and shared shapes.
 *
 * The domain is aligned to OWASP ASVS 5.0, the OWASP Top 10, CWE/SANS Top 25
 * and NIST SSDF. A category is not prose: it names the checks that implement it
 * and the corpus cases that prove them, so a category cannot exist without
 * evidence. `manual` and `unchecked` are first-class states — a control the
 * audit cannot prove is never rendered as a pass.
 *
 * Pure data and types: no filesystem, no detectors.
 */

import type { FindingConfidence, FindingDetector, FindingSeverity } from "../../finding"

/** The required web-security categories. */
const SECURITY_CATEGORY_IDS = [
  "authentication",
  "authorization",
  "session",
  "input",
  "ssrf",
  "crypto",
  "api-abuse",
  "business-logic",
  "files",
  "cloud-infra",
  "data-protection",
  "observability",
  "config",
  "threat-model",
] as const

export type SecurityCategoryId = (typeof SECURITY_CATEGORY_IDS)[number]

/** Own rule ids; the registry and the report share this one spelling. */
export const SECURITY_RULE_IDS = {
  authWeakPasswordHash: "security/auth-weak-password-hash",
  authPlaintextPassword: "security/auth-plaintext-password-compare",
  authWeakResetToken: "security/auth-weak-reset-token",
  authSessionFixation: "security/auth-session-fixation",
  authMissingLockout: "security/auth-login-without-lockout",

  authzIdor: "security/authz-idor",
  authzPrivilegeFromClient: "security/authz-privilege-from-client",
  authzAdminRoute: "security/authz-admin-route-unprotected",

  sessionCookieFlags: "security/session-cookie-flags",
  sessionCsrf: "security/session-csrf-missing",
  jwtAlgNone: "security/jwt-alg-none",
  jwtDecodeUnverified: "security/jwt-decode-unverified",
  jwtNoExpiry: "security/jwt-no-expiry",
  oauthMissingState: "security/oauth-missing-state",
  oauthMissingPkce: "security/oauth-missing-pkce",
  oauthOpenRedirect: "security/oauth-open-redirect",

  sqlInjection: "security/sql-injection",
  nosqlInjection: "security/nosql-injection",
  commandInjection: "security/command-injection",
  pathTraversal: "security/path-traversal",
  prototypePollution: "security/prototype-pollution",
  headerInjection: "security/header-injection",
  logInjection: "security/log-injection",
  xxe: "security/xxe-unsafe-parser",

  ssrfUserUrl: "security/ssrf-user-url",
  ssrfMetadata: "security/ssrf-metadata-endpoint",
  ssrfRedirectFollow: "security/ssrf-redirect-follow",

  weakCrypto: "security/weak-crypto-algorithm",
  legacySha1: "security/legacy-sha1-hash",
  tlsVerification: "security/tls-verification-disabled",
  insecureRandom: "security/insecure-random-token",
  secretInLog: "security/secret-in-log",

  unboundedPagination: "security/api-unbounded-pagination",
  exposesSecretField: "security/api-exposes-secret-field",

  priceFromClient: "security/logic-price-from-client",
  negativeQuantity: "security/logic-negative-quantity",
  toctou: "security/logic-toctou",

  uploadUnrestricted: "security/upload-unrestricted",
  zipBomb: "security/zip-archive-bomb",
  uploadOriginalName: "security/upload-original-name",

  iamWildcard: "security/iam-wildcard",
  publicBucket: "security/public-storage-bucket",
  ciSecretEcho: "security/ci-secret-echo",

  piiInLog: "security/pii-in-log",

  stackTrace: "security/stack-trace-exposure",
  debugEndpoint: "security/debug-endpoint",

  defaultCredentials: "security/default-credentials",
  debugMode: "security/debug-mode-enabled",
} as const

/**
 * Detectors this domain reuses instead of duplicating. The ids are the
 * registered language-pack / API-domain spellings; a test proves every one of
 * them resolves in the shipped registry.
 */
export const REUSED_SECURITY_RULE_IDS = {
  tsUnsafeHtml: "language/typescript/ts-unsafe-html-sink",
  tsDynamicEval: "language/typescript/ts-dynamic-eval",
  tsHardcodedSecret: "language/typescript/ts-hardcoded-secret",
  pyPickle: "language/python/py-pickle-load",
  pyYaml: "language/python/py-unsafe-yaml-load",
  pyDynamicEval: "language/python/py-dynamic-eval",
  pyShellTrue: "language/python/py-subprocess-shell-true",
  apiMassAssignment: "api/mass-assignment",
  apiGraphqlIntrospection: "api/graphql-introspection-enabled",
  apiGraphqlDepth: "api/graphql-no-depth-limit",
  apiWebhookUnverified: "api/webhook-unverified",
  apiMissingIdempotency: "api/rest-missing-idempotency",
  apiCorsCredentials: "api/cors-wildcard-credentials",
  assetIacOpenIngress: "asset/infra-iac-open-ingress",
  devopsDockerRootUser: "devops/docker/root-user",
  devopsDockerLatestTag: "devops/docker/latest-tag",
  devopsTerraformPublicResource: "devops/terraform/public-resource",
  devopsTerraformWildcardIam: "devops/terraform/wildcard-iam",
  devopsS3PublicBucket: "devops/s3/public-bucket",
  devopsS3NoEncryption: "devops/s3/no-encryption",
  devopsPrometheusNoAlerting: "devops/prometheus/no-alerting",
  devopsCiUnpinnedAction: "devops/ci/unpinned-action",
  devopsNginxMissingSecurityHeaders: "devops/nginx/missing-security-headers",
  devopsTraefikMissingSecurityHeaders: "devops/traefik/missing-security-headers",
  devopsCaddyMissingSecurityHeaders: "devops/caddy/missing-security-headers",
  devopsEnvoyMissingSecurityHeaders: "devops/envoy/missing-security-headers",
  devopsHaproxyMissingSecurityHeaders: "devops/haproxy/missing-security-headers",
  devopsNginxNoRateLimit: "devops/nginx/no-rate-limit",
  devopsTraefikNoRateLimit: "devops/traefik/no-rate-limit",
  devopsCaddyNoRateLimit: "devops/caddy/no-rate-limit",
  devopsEnvoyNoRateLimit: "devops/envoy/no-rate-limit",
  devopsHaproxyNoRateLimit: "devops/haproxy/no-rate-limit",
  devopsNginxMissingTls: "devops/nginx/missing-tls",
  devopsNginxMissingTlsRedirect: "devops/nginx/missing-tls-redirect",
  devopsTraefikMissingTlsRedirect: "devops/traefik/missing-tls-redirect",
  devopsCaddyPlainHttp: "devops/caddy/plain-http",
  devopsEnvoyMissingTls: "devops/envoy/missing-tls",
  devopsHaproxyMissingTls: "devops/haproxy/missing-tls",
  devopsNginxExposedAdmin: "devops/nginx/exposed-admin",
  devopsTraefikDashboardExposed: "devops/traefik/dashboard-exposed",
  devopsTraefikInsecureDashboard: "devops/traefik/insecure-dashboard",
  devopsCaddyExposedAdmin: "devops/caddy/exposed-admin",
  devopsEnvoyAdminExposed: "devops/envoy/admin-exposed",
  devopsHaproxyExposedStats: "devops/haproxy/exposed-stats",
  depsLockfileIntegrity: "deps/lockfile-integrity",
} as const

export interface SecurityCategory {
  id: SecurityCategoryId
  title: string
  /** ASVS 5.0 chapter(s) this category maps to. */
  asvs: readonly string[]
  /** Own or reused rule ids that implement the category. */
  checks: readonly string[]
  /** Corpus case ids that prove the checks (empty only for `manual`). */
  corpus: readonly string[]
  /** True when no automated check can exist; attestation is required. */
  manual?: boolean
}

/** The category catalog. A check without a corpus case is not expressible. */
export const SECURITY_CATEGORIES: readonly SecurityCategory[] = [
  {
    id: "authentication",
    title: "Authentication",
    asvs: ["V6"],
    checks: [
      SECURITY_RULE_IDS.authWeakPasswordHash,
      SECURITY_RULE_IDS.authPlaintextPassword,
      SECURITY_RULE_IDS.authWeakResetToken,
      SECURITY_RULE_IDS.authSessionFixation,
      SECURITY_RULE_IDS.authMissingLockout,
    ],
    corpus: ["sec-auth-defect", "sec-auth-clean"],
  },
  {
    id: "authorization",
    title: "Authorization",
    asvs: ["V8"],
    checks: [
      SECURITY_RULE_IDS.authzIdor,
      SECURITY_RULE_IDS.authzPrivilegeFromClient,
      SECURITY_RULE_IDS.authzAdminRoute,
    ],
    corpus: ["sec-authz-defect", "sec-authz-clean"],
  },
  {
    id: "session",
    title: "Session and tokens",
    asvs: ["V7", "V9", "V10"],
    checks: [
      SECURITY_RULE_IDS.sessionCookieFlags,
      SECURITY_RULE_IDS.sessionCsrf,
      SECURITY_RULE_IDS.jwtAlgNone,
      SECURITY_RULE_IDS.jwtDecodeUnverified,
      SECURITY_RULE_IDS.jwtNoExpiry,
      SECURITY_RULE_IDS.oauthMissingState,
      SECURITY_RULE_IDS.oauthMissingPkce,
      SECURITY_RULE_IDS.oauthOpenRedirect,
    ],
    corpus: ["sec-session-defect", "sec-session-clean"],
  },
  {
    id: "input",
    title: "Input and output",
    asvs: ["V1", "V2"],
    checks: [
      SECURITY_RULE_IDS.sqlInjection,
      SECURITY_RULE_IDS.nosqlInjection,
      SECURITY_RULE_IDS.commandInjection,
      SECURITY_RULE_IDS.pathTraversal,
      SECURITY_RULE_IDS.prototypePollution,
      SECURITY_RULE_IDS.headerInjection,
      SECURITY_RULE_IDS.logInjection,
      SECURITY_RULE_IDS.xxe,
      REUSED_SECURITY_RULE_IDS.tsUnsafeHtml,
      REUSED_SECURITY_RULE_IDS.pyPickle,
      REUSED_SECURITY_RULE_IDS.pyYaml,
      REUSED_SECURITY_RULE_IDS.tsDynamicEval,
      REUSED_SECURITY_RULE_IDS.pyDynamicEval,
      REUSED_SECURITY_RULE_IDS.pyShellTrue,
    ],
    corpus: ["sec-input-defect", "sec-input-clean", "sec-input-py-defect", "sec-input-py-clean"],
  },
  {
    id: "ssrf",
    title: "SSRF and egress",
    asvs: ["V12"],
    checks: [
      SECURITY_RULE_IDS.ssrfUserUrl,
      SECURITY_RULE_IDS.ssrfMetadata,
      SECURITY_RULE_IDS.ssrfRedirectFollow,
    ],
    corpus: ["sec-ssrf-defect", "sec-ssrf-clean"],
  },
  {
    id: "crypto",
    title: "Cryptography and secrets",
    asvs: ["V11", "V12"],
    checks: [
      SECURITY_RULE_IDS.weakCrypto,
      SECURITY_RULE_IDS.legacySha1,
      REUSED_SECURITY_RULE_IDS.devopsS3NoEncryption,
      SECURITY_RULE_IDS.tlsVerification,
      SECURITY_RULE_IDS.insecureRandom,
      SECURITY_RULE_IDS.secretInLog,
      REUSED_SECURITY_RULE_IDS.tsHardcodedSecret,
    ],
    corpus: ["sec-crypto-defect", "sec-crypto-clean"],
  },
  {
    id: "api-abuse",
    title: "API abuse",
    asvs: ["V4"],
    checks: [
      SECURITY_RULE_IDS.unboundedPagination,
      SECURITY_RULE_IDS.exposesSecretField,
      REUSED_SECURITY_RULE_IDS.apiMassAssignment,
      REUSED_SECURITY_RULE_IDS.apiGraphqlIntrospection,
      REUSED_SECURITY_RULE_IDS.apiGraphqlDepth,
      REUSED_SECURITY_RULE_IDS.apiWebhookUnverified,
      REUSED_SECURITY_RULE_IDS.apiMissingIdempotency,
      REUSED_SECURITY_RULE_IDS.apiCorsCredentials,
      REUSED_SECURITY_RULE_IDS.devopsNginxNoRateLimit,
      REUSED_SECURITY_RULE_IDS.devopsTraefikNoRateLimit,
      REUSED_SECURITY_RULE_IDS.devopsCaddyNoRateLimit,
      REUSED_SECURITY_RULE_IDS.devopsEnvoyNoRateLimit,
      REUSED_SECURITY_RULE_IDS.devopsHaproxyNoRateLimit,
    ],
    corpus: ["sec-api-defect", "sec-api-clean"],
  },
  {
    id: "business-logic",
    title: "Business logic",
    asvs: ["V2"],
    checks: [
      SECURITY_RULE_IDS.priceFromClient,
      SECURITY_RULE_IDS.negativeQuantity,
      SECURITY_RULE_IDS.toctou,
    ],
    corpus: ["sec-logic-defect", "sec-logic-clean"],
  },
  {
    id: "files",
    title: "Files and media",
    asvs: ["V5"],
    checks: [SECURITY_RULE_IDS.uploadUnrestricted, SECURITY_RULE_IDS.zipBomb, SECURITY_RULE_IDS.uploadOriginalName],
    corpus: ["sec-files-defect", "sec-files-clean"],
  },
  {
    id: "cloud-infra",
    title: "Cloud and infrastructure",
    asvs: ["V13"],
    checks: [
      SECURITY_RULE_IDS.iamWildcard,
      SECURITY_RULE_IDS.publicBucket,
      SECURITY_RULE_IDS.ciSecretEcho,
      REUSED_SECURITY_RULE_IDS.devopsDockerRootUser,
      REUSED_SECURITY_RULE_IDS.devopsDockerLatestTag,
      REUSED_SECURITY_RULE_IDS.devopsTerraformPublicResource,
      REUSED_SECURITY_RULE_IDS.devopsTerraformWildcardIam,
      REUSED_SECURITY_RULE_IDS.devopsS3PublicBucket,
      REUSED_SECURITY_RULE_IDS.devopsCiUnpinnedAction,
      REUSED_SECURITY_RULE_IDS.assetIacOpenIngress,
      REUSED_SECURITY_RULE_IDS.depsLockfileIntegrity,
    ],
    corpus: [
      "sec-cloud-defect",
      "sec-cloud-clean",
      "sec-cloud-tf-public-defect",
      "sec-cloud-tf-public-clean",
      "sec-cloud-tf-wildcard-defect",
      "sec-cloud-tf-wildcard-clean",
      "sec-cloud-bucket-defect",
      "sec-cloud-bucket-clean",
      "sec-cloud-tf-jsonencode-defect",
      "sec-cloud-tf-jsonencode-clean",
    ],
  },
  {
    id: "data-protection",
    title: "Data protection",
    asvs: ["V14"],
    checks: [SECURITY_RULE_IDS.piiInLog],
    corpus: ["sec-data-defect", "sec-data-clean"],
  },
  {
    id: "observability",
    title: "Observability and incident",
    asvs: ["V16"],
    checks: [
      SECURITY_RULE_IDS.stackTrace,
      SECURITY_RULE_IDS.debugEndpoint,
      REUSED_SECURITY_RULE_IDS.devopsPrometheusNoAlerting,
    ],
    corpus: ["sec-observability-defect", "sec-observability-clean"],
  },
  {
    id: "config",
    title: "Configuration",
    asvs: ["V13"],
    checks: [
      SECURITY_RULE_IDS.defaultCredentials,
      SECURITY_RULE_IDS.debugMode,
      REUSED_SECURITY_RULE_IDS.devopsNginxMissingSecurityHeaders,
      REUSED_SECURITY_RULE_IDS.devopsTraefikMissingSecurityHeaders,
      REUSED_SECURITY_RULE_IDS.devopsCaddyMissingSecurityHeaders,
      REUSED_SECURITY_RULE_IDS.devopsEnvoyMissingSecurityHeaders,
      REUSED_SECURITY_RULE_IDS.devopsHaproxyMissingSecurityHeaders,
      REUSED_SECURITY_RULE_IDS.devopsNginxMissingTls,
      REUSED_SECURITY_RULE_IDS.devopsNginxMissingTlsRedirect,
      REUSED_SECURITY_RULE_IDS.devopsTraefikMissingTlsRedirect,
      REUSED_SECURITY_RULE_IDS.devopsCaddyPlainHttp,
      REUSED_SECURITY_RULE_IDS.devopsEnvoyMissingTls,
      REUSED_SECURITY_RULE_IDS.devopsHaproxyMissingTls,
      REUSED_SECURITY_RULE_IDS.devopsNginxExposedAdmin,
      REUSED_SECURITY_RULE_IDS.devopsTraefikDashboardExposed,
      REUSED_SECURITY_RULE_IDS.devopsTraefikInsecureDashboard,
      REUSED_SECURITY_RULE_IDS.devopsCaddyExposedAdmin,
      REUSED_SECURITY_RULE_IDS.devopsEnvoyAdminExposed,
      REUSED_SECURITY_RULE_IDS.devopsHaproxyExposedStats,
    ],
    corpus: ["sec-config-defect", "sec-config-clean"],
  },
  {
    id: "threat-model",
    title: "Threat model",
    asvs: ["V15"],
    checks: [],
    corpus: [],
    manual: true,
  },
]

/** A human-only control. It is rendered as attestation, never as a pass. */
export interface SecurityManualControl {
  id: string
  title: string
  reason: string
}

export const SECURITY_MANUAL_CONTROLS: readonly SecurityManualControl[] = [
  { id: "manual/mfa", title: "MFA enrollment and enforcement", reason: "ASVS V6.4: the deployed identity provider decides enrollment" },
  { id: "manual/csrf-policy", title: "CSRF policy for the whole app", reason: "ASVS V7.1: framework-wide middleware and SameSite policy" },
  { id: "manual/crypto-at-rest", title: "KMS policy effectiveness", reason: "ASVS V11.2: the devops s3 rule covers at-rest flags; key policy effectiveness is outside the source" },
  { id: "manual/crypto-key-rotation", title: "Key management and rotation", reason: "ASVS V11.3: rotation is an operational control" },
  { id: "manual/data-retention", title: "PII retention and deletion", reason: "ASVS V14.2: retention periods are a policy decision" },
  { id: "manual/data-masking", title: "PII masking in backups and exports", reason: "ASVS V14.3: masking covers stores the audit cannot read" },
  { id: "manual/observability-audit-integrity", title: "Tamper-proof audit log", reason: "ASVS V16.1: WORM storage and log shipping are deployment controls" },
  { id: "manual/observability-alerting", title: "Alert routing and on-call", reason: "ASVS V16.3: the devops prometheus rule covers alerting-rule presence; routing and escalation are operational" },
  { id: "manual/cloud-iam-review", title: "Cloud IAM review", reason: "ASVS V13.1: effective permissions are evaluated in the account" },
  { id: "manual/threat-model-signoff", title: "Threat model sign-off (STRIDE, trust boundaries, auth flows)", reason: "ASVS V15.1: a human reviews the model and attack surface" },
]

/** A control the source cannot decide even with an adapter. Never a pass. */
interface SecurityUncheckedArea {
  id: string
  title: string
  reason: string
}

export const SECURITY_UNCHECKED_AREAS: readonly SecurityUncheckedArea[] = [
  { id: "unchecked/dns-rebinding", title: "DNS rebinding and egress", reason: "requires runtime name resolution; source cannot prove the resolved address" },
  { id: "unchecked/kms-policy", title: "KMS/Vault policy", reason: "the deployed key policy is not in the repository" },
  { id: "unchecked/backup-restore", title: "Backup and restore drill", reason: "an operational drill, not a source fact" },
  { id: "unchecked/container-runtime-profile", title: "Effective seccomp/capabilities", reason: "depends on the container runtime profile" },
  { id: "unchecked/upload-content-scanning", title: "Upload content scanning", reason: "the scanner verdict is produced by an external service" },
  { id: "unchecked/observability-admin", title: "Observability admin bind", reason: "the devops observability adapter does not evaluate Prometheus/Grafana bind addresses" },
]

/** One detector occurrence, before the finding contract is built. */
export interface SecurityHit {
  line: number
  evidence: string
  symbol?: string
  detail?: string
}

/** Which matcher family a file needs. */
type SecurityFileKind = "code" | "config"

export interface SecurityFile {
  /** Repository-relative path with forward slashes. */
  path: string
  source: string
  /** Comment-stripped source; same length as `source`, newlines preserved. */
  probe: string
  extension: string
  basename: string
  /** Canonical language of the file (`typescript`, `python`, `json`, …). */
  language: string
  kind: SecurityFileKind
}

export interface SecurityRuleDefinition {
  id: string
  category: SecurityCategoryId
  /** ASVS 5.0 requirement ids. */
  asvs: readonly string[]
  /** CWE ids. */
  cwe: readonly number[]
  severity: FindingSeverity
  confidence: FindingConfidence
  detector?: FindingDetector
  scope: string
  message: string
  /** True only when a clean corpus case proves zero false positives. */
  blockingEligible?: boolean
  /** Files this rule can inspect; used for evaluated-surface coverage. */
  surface?: (file: SecurityFile) => boolean
  /** `undefined` from the matcher means "this file is not the rule's surface". */
  match: (file: SecurityFile) => SecurityHit[]
}

type SecurityCoverageStatus = "checked" | "empty" | "manual" | "unchecked"

export interface SecurityCoverageEntry {
  id: SecurityCategoryId
  title: string
  status: SecurityCoverageStatus
  files: number
  findings: number
  checks: readonly string[]
  signals: readonly string[]
  reason?: string
}

export interface SecurityUncheckedEntry {
  id: string
  title: string
  reason: string
  files: number
}

export interface SecurityScanResult {
  findings: import("../../finding").AuditFinding[]
  categories: SecurityCoverageEntry[]
  unchecked: readonly SecurityUncheckedEntry[]
  manual: readonly SecurityManualControl[]
  /** Rules with clean-corpus FP=0 proof held by the domain test suite. */
  blocking: readonly string[]
  /** Rule id -> number of files the rule inspected (its evaluated surface). */
  evaluated: Readonly<Record<string, number>>
  stats: { files: number; findings: number; codeFiles: number; configFiles: number }
}

export interface SecurityCategoryReport extends SecurityCoverageEntry {
  corpus: readonly string[]
  confirmed: number
  /** True when a check is in `blocking`. */
  gate: boolean
}

export interface SecurityReport {
  categories: SecurityCategoryReport[]
  findings: number
  confirmed: number
  unchecked: readonly SecurityUncheckedEntry[]
  manual: readonly SecurityManualControl[]
  blocking: readonly string[]
}
