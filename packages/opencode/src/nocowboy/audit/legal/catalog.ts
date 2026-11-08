/**
 * The 152-FZ compliance checklist.
 *
 * This is a catalog, not a legal opinion. It maps the Russian personal-data law
 * onto two kinds of evidence:
 *
 *   - a deterministic or semantic check over code, configuration and docs;
 *   - a manual control that only a lawyer or DPO can attest.
 *
 * A category is valid only when it names at least one of the two. The test
 * suite enforces that, so a checklist row cannot exist without evidence of how
 * it is satisfied. Organisational controls are never rendered as `clean`: an
 * unattested control is `unchecked`.
 *
 * The catalog imports the finding types only; it stays free of filesystem and
 * detector code so `registry.ts` can read it without an import cycle.
 */

import type { DomainRuleDescriptor } from "../contract/domain/types"
import type { FindingDetector } from "../finding"

export const LEGAL_RULE_VERSION = "1.0.0"
export const LEGAL_REPRO = "nocowboy audit legal"

export const LEGAL_RULE_IDS = {
  consentPrechecked: "legal/consent-prechecked",
  consentNotGranular: "legal/consent-not-granular",
  consentWithdrawalMissing: "legal/consent-withdrawal-missing",
  piiInLogs: "legal/pii-in-logs",
  subjectDeleteMissing: "legal/subject-delete-missing",
  subjectExportMissing: "legal/subject-export-missing",
  nonRuDataRegion: "legal/non-ru-data-region",
  crossBorderTracker: "legal/cross-border-tracker",
  cookieConsentMissing: "legal/cookie-consent-missing",
  retentionMissing: "legal/retention-missing",
  tlsDisabled: "legal/tls-disabled",
  privacyPolicyMissing: "legal/privacy-policy-missing",
  privacyPolicyIncomplete: "legal/privacy-policy-incomplete",
  marketingOptOutMissing: "legal/marketing-opt-out-missing",
  specialCategoryConsentMissing: "legal/special-category-consent-missing",
  piiFlowReview: "legal/pii-flow-review",
} as const

export type LegalRuleId = (typeof LEGAL_RULE_IDS)[keyof typeof LEGAL_RULE_IDS]

export interface LegalRule {
  id: string
  version: string
  /** The 152-FZ article the finding cites. Part of every finding message. */
  article: string
  title: string
  scope: string
  detector: FindingDetector
  /**
   * True only when this domain's clean corpus proves zero false positives. The
   * domain marks such a rule blocking; promotion to the shared merge gate
   * remains a separate, precision-policy decision.
   */
  blockingEligible?: boolean
}

function rule(
  id: string,
  article: string,
  title: string,
  scope: string,
  detector: FindingDetector = "deterministic",
  blockingEligible = false,
): LegalRule {
  return {
    id,
    version: LEGAL_RULE_VERSION,
    article,
    title,
    scope,
    detector,
    ...(blockingEligible ? { blockingEligible: true } : {}),
  }
}

/**
 * Registry catalog for the legal domain; appended to `CORE_RULES`.
 *
 * `blockingEligible` is set only where the pattern itself is proof (a literal
 * pre-checked attribute, a PII-named value in a log call, a tracker URL) and
 * the clean fixtures keep it silent. A TLS opt-out is deliberately *not*
 * blocking: the code proves the option, not that the path carries personal
 * data, so it stays a hypothesis. Everything else is a hypothesis too:
 * absence of a route or a policy in the scanned tree is a signal, not a
 * criminal finding.
 */
export const LEGAL_RULES: readonly LegalRule[] = [
  rule(
    LEGAL_RULE_IDS.consentPrechecked,
    "152-ФЗ ст. 9 ч. 1",
    "consent control is pre-checked by default",
    "form consent checkbox/radio rendered checked or defaultChecked",
    "deterministic",
    true,
  ),
  rule(
    LEGAL_RULE_IDS.consentNotGranular,
    "152-ФЗ ст. 9 ч. 1",
    "one consent bundles personal-data processing and marketing",
    "a single consent control whose label covers processing and advertising/newsletters",
  ),
  rule(
    LEGAL_RULE_IDS.consentWithdrawalMissing,
    "152-ФЗ ст. 9 ч. 2",
    "consent has no visible withdrawal path",
    "a consent control in the tree and no revocation/withdrawal marker anywhere",
  ),
  rule(
    LEGAL_RULE_IDS.piiInLogs,
    "152-ФЗ ст. 19 ч. 1",
    "personal data is written to a log",
    "a log/print call whose argument reads a PII-named value",
    "deterministic",
    true,
  ),
  rule(
    LEGAL_RULE_IDS.subjectDeleteMissing,
    "152-ФЗ ст. 14 ч. 1, ст. 20 ч. 1, ст. 21",
    "no subject-facing deletion route",
    "self-service personal-data routes exist without a DELETE route",
  ),
  rule(
    LEGAL_RULE_IDS.subjectExportMissing,
    "152-ФЗ ст. 14 ч. 1, ст. 20 ч. 1",
    "no subject-facing export route",
    "self-service personal-data routes exist without an export/download route",
  ),
  rule(
    LEGAL_RULE_IDS.nonRuDataRegion,
    "152-ФЗ ст. 18.1 ч. 1",
    "data storage is configured outside the Russian Federation",
    "database/cloud/storage config naming a non-RF region",
  ),
  rule(
    LEGAL_RULE_IDS.crossBorderTracker,
    "152-ФЗ ст. 12 ч. 1, ст. 18.1 ч. 1",
    "third-party tracker sends data across the border",
    "a known foreign analytics/ads host in client code or configuration",
    "deterministic",
    true,
  ),
  rule(
    LEGAL_RULE_IDS.cookieConsentMissing,
    "152-ФЗ ст. 9 ч. 1",
    "cookies/trackers run without a consent gate",
    "a tracker is present and no cookie-consent component or state exists",
  ),
  rule(
    LEGAL_RULE_IDS.retentionMissing,
    "152-ФЗ ст. 5 ч. 7, ст. 21",
    "personal data has no retention or destruction rule",
    "a PII schema/model in a tree with no retention, TTL or purge marker",
  ),
  rule(
    LEGAL_RULE_IDS.tlsDisabled,
    "152-ФЗ ст. 19 ч. 1",
    "personal-data transport disables TLS verification",
    "sslmode/ssl/tls options that disable encryption or certificate checks",
  ),
  rule(
    LEGAL_RULE_IDS.privacyPolicyMissing,
    "152-ФЗ ст. 18.1 ч. 2",
    "no privacy policy in the audited tree",
    "a personal-data surface exists and no policy document was found",
  ),
  rule(
    LEGAL_RULE_IDS.privacyPolicyIncomplete,
    "152-ФЗ ст. 18.1 ч. 2, ст. 22",
    "privacy policy omits the operator, contact or DPO",
    "a policy document without an operator, a contact or a responsible-person clause",
  ),
  rule(
    LEGAL_RULE_IDS.marketingOptOutMissing,
    "152-ФЗ ст. 9 ч. 1; 38-ФЗ ст. 18",
    "marketing messages have no opt-out",
    "a marketing send path and no unsubscribe/opt-out marker anywhere",
  ),
  rule(
    LEGAL_RULE_IDS.specialCategoryConsentMissing,
    "152-ФЗ ст. 10 ч. 1",
    "special-category data has no consent marker",
    "a schema with biometric/health/religion/etc. fields and no consent field",
  ),
  rule(
    LEGAL_RULE_IDS.piiFlowReview,
    "152-ФЗ ст. 5, 6, 9, 12, 18.1",
    "PII data flow needs a semantic review",
    "purpose, minimisation, cross-border and processor facts a rule cannot prove",
    "semantic",
  ),
]

const RULE_BY_ID: ReadonlyMap<string, LegalRule> = new Map(LEGAL_RULES.map((entry) => [entry.id, entry]))

/** The catalog entry for a rule id; throws on an unknown id (a programming error). */
export function legalRule(ruleId: string): LegalRule {
  const entry = RULE_BY_ID.get(ruleId)
  if (!entry) throw new Error(`unknown legal rule id: ${ruleId}`)
  return entry
}

/** Registry descriptors: the catalog without the domain-only eligibility flag. */
export const LEGAL_RULE_DESCRIPTORS: readonly DomainRuleDescriptor[] = LEGAL_RULES.map((entry) => ({
  language: "any",
  id: entry.id,
  version: entry.version,
  scope: entry.scope,
  detector: entry.detector,
  autofixable: false,
  ...(entry.blockingEligible ? { blockingEligible: true } : {}),
}))

export type LegalCategoryId =
  | "consent"
  | "minimisation"
  | "localisation"
  | "subject-rights"
  | "protection"
  | "organisational"
  | "transparency"
  | "incidents"
  | "marketing"
  | "cookies"
  | "contracts"
  | "retention"
  | "access"
  | "special-categories"
  | "employees"

/**
 * A control the audit cannot execute. `status` is derived from an attestation:
 * without one the control is `unchecked`, never clean.
 */
export interface LegalManualControl {
  id: string
  title: string
  article: string
  category: LegalCategoryId
}

export const LEGAL_MANUAL_CONTROLS: readonly LegalManualControl[] = [
  {
    id: "marketing-consent",
    title: "separate, provable opt-in for advertising and newsletters",
    article: "152-ФЗ ст. 9 ч. 1; 38-ФЗ ст. 18",
    category: "consent",
  },
  {
    id: "data-minimisation",
    title: "every processed field has a stated purpose and is necessary",
    article: "152-ФЗ ст. 5 ч. 1 п. 3",
    category: "minimisation",
  },
  {
    id: "purpose-limitation",
    title: "purposes are fixed, compatible and not reused for an unrelated purpose",
    article: "152-ФЗ ст. 5 ч. 2",
    category: "minimisation",
  },
  {
    id: "cross-border-notification",
    title: "Roskomnadzor notified before a cross-border transfer",
    article: "152-ФЗ ст. 12 ч. 3",
    category: "localisation",
  },
  {
    id: "cloud-region-attestation",
    title: "provider contract fixes the Russian region for DB, object storage and backups",
    article: "152-ФЗ ст. 18.1 ч. 1",
    category: "localisation",
  },
  {
    id: "rights-response-deadline",
    title: "subject requests answered within the legal deadline (documented SLA)",
    article: "152-ФЗ ст. 20 ч. 1",
    category: "subject-rights",
  },
  {
    id: "rights-identity-verification",
    title: "identity verified before access, export or deletion",
    article: "152-ФЗ ст. 20 ч. 5",
    category: "subject-rights",
  },
  {
    id: "rights-access-procedure",
    title: "documented request channel and a register of subject requests",
    article: "152-ФЗ ст. 14, ст. 20",
    category: "subject-rights",
  },
  {
    id: "encryption-at-rest",
    title: "disk and backup encryption at rest with key management",
    article: "152-ФЗ ст. 19 ч. 1",
    category: "protection",
  },
  {
    id: "backup-restore",
    title: "backups restored in a drill; restore point recorded",
    article: "152-ФЗ ст. 19 ч. 1",
    category: "protection",
  },
  {
    id: "pentest",
    title: "independent penetration test / vulnerability assessment",
    article: "152-ФЗ ст. 19 ч. 1",
    category: "protection",
  },
  {
    id: "dpo-appointment",
    title: "responsible for personal-data processing appointed by order",
    article: "152-ФЗ ст. 18.1 ч. 1",
    category: "organisational",
  },
  {
    id: "roskomnadzor-notification",
    title: "operator notified Roskomnadzor before processing",
    article: "152-ФЗ ст. 22 ч. 1",
    category: "organisational",
  },
  {
    id: "processing-registry",
    title: "record of processing operations maintained",
    article: "152-ФЗ ст. 18.1 ч. 2",
    category: "organisational",
  },
  {
    id: "policy-approval",
    title: "privacy policy and internal processing policy approved",
    article: "152-ФЗ ст. 18.1 ч. 2",
    category: "organisational",
  },
  {
    id: "training",
    title: "staff handling personal data trained and briefed",
    article: "152-ФЗ ст. 18.1 ч. 4",
    category: "organisational",
  },
  {
    id: "processors-list",
    title: "processors and third parties are listed in the published policy",
    article: "152-ФЗ ст. 18.1 ч. 2",
    category: "transparency",
  },
  {
    id: "incident-plan",
    title: "incident response plan with roles and notification deadlines",
    article: "152-ФЗ ст. 19 ч. 1, ст. 21",
    category: "incidents",
  },
  {
    id: "incident-notification",
    title: "Roskomnadzor notified of a personal-data incident within 24 hours",
    article: "152-ФЗ ст. 21 ч. 3.1",
    category: "incidents",
  },
  {
    id: "incident-investigation",
    title: "incident investigated; cause and remediation recorded",
    article: "152-ФЗ ст. 19 ч. 1",
    category: "incidents",
  },
  {
    id: "cookie-categories",
    title: "cookies classified (necessary/analytics/marketing) with per-category consent",
    article: "152-ФЗ ст. 9",
    category: "cookies",
  },
  {
    id: "cookie-third-parties",
    title: "every cookie/tracker vendor is listed with its legal basis",
    article: "152-ФЗ ст. 9, ст. 18.1",
    category: "cookies",
  },
  {
    id: "dpa-processors",
    title: "DPA / processing instruction signed with every processor",
    article: "152-ФЗ ст. 6 ч. 3",
    category: "contracts",
  },
  {
    id: "destruction-acts",
    title: "destruction acts recorded when the retention period expires",
    article: "152-ФЗ ст. 21",
    category: "retention",
  },
  {
    id: "backup-deletion",
    title: "personal data is deleted from backups on destruction",
    article: "152-ФЗ ст. 21",
    category: "retention",
  },
  {
    id: "retention-policy",
    title: "retention periods set per data category and enforced by a purge job",
    article: "152-ФЗ ст. 5 ч. 7",
    category: "retention",
  },
  {
    id: "access-least-privilege",
    title: "role-based least-privilege access reviewed",
    article: "152-ФЗ ст. 19 ч. 1",
    category: "access",
  },
  {
    id: "admin-mfa",
    title: "MFA enforced for administrators and privileged accounts",
    article: "152-ФЗ ст. 19 ч. 1",
    category: "access",
  },
  {
    id: "access-audit-logs",
    title: "access to personal data is logged and reviewed",
    article: "152-ФЗ ст. 19 ч. 1",
    category: "access",
  },
  {
    id: "biometric-consent",
    title: "separate written consent for biometric data",
    article: "152-ФЗ ст. 11 ч. 1",
    category: "special-categories",
  },
  {
    id: "children-parental-consent",
    title: "parental/guardian consent for minors' data",
    article: "152-ФЗ ст. 9",
    category: "special-categories",
  },
  {
    id: "special-storage",
    title: "special categories stored separately with stricter controls",
    article: "152-ФЗ ст. 10 ч. 2",
    category: "special-categories",
  },
  {
    id: "employee-data-perimeter",
    title: "employee personal data kept in a separate HR perimeter with its own access",
    article: "152-ФЗ ст. 5; ТК РФ ст. 88",
    category: "employees",
  },
  {
    id: "employee-consent",
    title: "employees informed and consented to processing where required",
    article: "ТК РФ ст. 86–88",
    category: "employees",
  },
]

export interface LegalCategory {
  id: LegalCategoryId
  title: string
  articles: string
  /** Rule ids (deterministic or semantic) that implement the category. */
  checks: readonly string[]
  /** Manual control ids that cover the category. */
  manual: readonly string[]
  /** Clean/defect corpus cases that prove the category's checks. */
  corpus: readonly string[]
}

/**
 * The checklist. Every category has a check or a manual attestation; the test
 * suite refuses an empty category and an unresolvable id.
 */
export const LEGAL_CATEGORIES: readonly LegalCategory[] = [
  {
    id: "consent",
    title: "Legal basis and consent",
    articles: "152-ФЗ ст. 6, 9",
    checks: [
      LEGAL_RULE_IDS.consentPrechecked,
      LEGAL_RULE_IDS.consentNotGranular,
      LEGAL_RULE_IDS.consentWithdrawalMissing,
    ],
    manual: ["marketing-consent"],
    corpus: [
      "legal-consent-clean",
      "legal-consent-defect",
      "legal-single-line-consent-clean",
      "legal-single-line-consent-defect",
    ],
  },
  {
    id: "minimisation",
    title: "Principles and minimisation",
    articles: "152-ФЗ ст. 5",
    checks: [],
    manual: ["data-minimisation", "purpose-limitation"],
    corpus: ["legal-retention-clean", "legal-retention-defect"],
  },
  {
    id: "localisation",
    title: "Localisation and cross-border transfer",
    articles: "152-ФЗ ст. 18.1, 12",
    checks: [LEGAL_RULE_IDS.nonRuDataRegion, LEGAL_RULE_IDS.crossBorderTracker],
    manual: ["cross-border-notification", "cloud-region-attestation"],
    corpus: [
      "legal-localisation-clean",
      "legal-localisation-defect",
      "legal-single-line-tracker-defect",
    ],
  },
  {
    id: "subject-rights",
    title: "Subject rights",
    articles: "152-ФЗ ст. 14, 20, 21",
    checks: [LEGAL_RULE_IDS.subjectDeleteMissing, LEGAL_RULE_IDS.subjectExportMissing],
    manual: ["rights-response-deadline", "rights-identity-verification", "rights-access-procedure"],
    corpus: ["legal-rights-clean", "legal-rights-defect"],
  },
  {
    id: "protection",
    title: "Protection measures",
    articles: "152-ФЗ ст. 19",
    checks: [LEGAL_RULE_IDS.piiInLogs, LEGAL_RULE_IDS.tlsDisabled],
    manual: ["encryption-at-rest", "backup-restore", "pentest"],
    corpus: [
      "legal-pii-logs-clean",
      "legal-pii-logs-defect",
      "legal-tls-clean",
      "legal-tls-defect",
      "legal-json-archive-clean",
      "legal-json-tls-defect",
      "legal-tls-regex-clean",
      "legal-tls-regex-option-defect",
      "legal-quoted-url-tls-defect",
      "legal-single-line-jsx-clean",
    ],
  },
  {
    id: "organisational",
    title: "Organisational measures",
    articles: "152-ФЗ ст. 6 ч. 3, 18.1, 22",
    checks: [],
    manual: ["dpo-appointment", "roskomnadzor-notification", "processing-registry", "policy-approval", "training"],
    corpus: ["legal-policy-clean", "legal-policy-defect"],
  },
  {
    id: "transparency",
    title: "Transparency",
    articles: "152-ФЗ ст. 18.1",
    checks: [LEGAL_RULE_IDS.privacyPolicyMissing, LEGAL_RULE_IDS.privacyPolicyIncomplete],
    manual: ["processors-list"],
    corpus: [
      "legal-policy-clean",
      "legal-policy-defect",
      "legal-policy-missing-defect",
    ],
  },
  {
    id: "incidents",
    title: "Incidents",
    articles: "152-ФЗ ст. 19, 21",
    checks: [],
    manual: ["incident-plan", "incident-notification", "incident-investigation"],
    corpus: ["legal-protection-clean", "legal-protection-defect"],
  },
  {
    id: "marketing",
    title: "Marketing and advertising",
    articles: "152-ФЗ ст. 9; 38-ФЗ ст. 18",
    checks: [LEGAL_RULE_IDS.marketingOptOutMissing, LEGAL_RULE_IDS.consentNotGranular],
    manual: [],
    corpus: ["legal-marketing-clean", "legal-marketing-defect"],
  },
  {
    id: "cookies",
    title: "Cookies and trackers",
    articles: "152-ФЗ ст. 9, 12",
    checks: [LEGAL_RULE_IDS.cookieConsentMissing, LEGAL_RULE_IDS.crossBorderTracker],
    manual: ["cookie-categories", "cookie-third-parties"],
    corpus: [
      "legal-localisation-clean",
      "legal-localisation-defect",
      "legal-single-line-tracker-defect",
    ],
  },
  {
    id: "contracts",
    title: "Processor contracts",
    articles: "152-ФЗ ст. 6 ч. 3, 12",
    checks: [],
    manual: ["dpa-processors"],
    corpus: ["legal-policy-clean", "legal-policy-defect"],
  },
  {
    id: "retention",
    title: "Retention and destruction",
    articles: "152-ФЗ ст. 5 ч. 7, 21",
    checks: [LEGAL_RULE_IDS.retentionMissing],
    manual: ["destruction-acts", "backup-deletion", "retention-policy"],
    corpus: ["legal-retention-clean", "legal-retention-defect"],
  },
  {
    id: "access",
    title: "Access control",
    articles: "152-ФЗ ст. 19",
    checks: [],
    manual: ["access-least-privilege", "admin-mfa", "access-audit-logs"],
    corpus: ["legal-protection-clean", "legal-protection-defect"],
  },
  {
    id: "special-categories",
    title: "Special categories and children",
    articles: "152-ФЗ ст. 10, 11",
    checks: [LEGAL_RULE_IDS.specialCategoryConsentMissing],
    manual: ["biometric-consent", "children-parental-consent", "special-storage"],
    corpus: ["legal-special-clean", "legal-special-defect"],
  },
  {
    id: "employees",
    title: "Employee data",
    articles: "ТК РФ ст. 86–88; 152-ФЗ ст. 5",
    checks: [],
    manual: ["employee-data-perimeter", "employee-consent"],
    corpus: ["legal-policy-clean"],
  },
]

/**
 * The disclaimer is part of the contract: every rendered legal section leads
 * with it, and the report test pins it. Wording is deliberately narrow — the
 * audit proves code facts, not lawful processing.
 */
export const LEGAL_DISCLAIMER =
  "Compliance checklist, not legal advice. This section proves only what code, configuration and documentation show. " +
  "It cannot establish a lawful basis, a valid Roskomnadzor notification, a signed DPA or a completed incident response. " +
  "Organisational facts stay `unchecked` until a lawyer or DPO attests them with a witness, date and reference. " +
  "A clean code/config section does not make the processing lawful under 152-ФЗ."
