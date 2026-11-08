/**
 * Legal-domain corpus.
 *
 * Each case is a self-contained miniature project. A clean case must produce
 * zero findings from every legal check; a defect case must produce exactly the
 * rules it names (an unlisted finding is an over-reach). The corpus is
 * in-memory on purpose: the same `analyzeLegalFiles` seam the report uses, with
 * no copy of a detector.
 */

import type { LegalFile } from "../../../../../src/nocowboy/audit/legal"

export interface LegalCorpusCase {
  id: string
  verdict: "clean" | "defect"
  files: readonly LegalFile[]
  /** Rules a defect case must produce. Required for `verdict: "defect"`. */
  expectedRules?: readonly string[]
  note: string
}

const POLICY = `# Privacy Policy

Operator: OOO Example (ИНН 7700000000).
We process personal data to provide the service and support users.
Contact: privacy@example.ru, phone +7 495 000-00-00.
Responsible for the organization of processing (DPO): Ivan Petrov.
`

const PARTIAL_POLICY = `# Privacy Policy

We process personal data.
`

const CONSENT_CLEAN = `export function ConsentForm() {
  return (
    <form>
      <label>
        <input type="checkbox" checked={accepted} onChange={accept} />
        I agree to personal data processing
      </label>
      <label>
        <input type="checkbox" checked={marketing} onChange={marketingChange} />
        Send me marketing newsletters
      </label>
      <a href="/consent/withdraw">Withdraw consent</a>
    </form>
  )
}
`

const CONSENT_DEFECT = `export function ConsentForm() {
  return (
    <form>
      <label>
        <input type="checkbox" checked />
        I agree to personal data processing and marketing newsletters
      </label>
    </form>
  )
}
`

const RIGHTS_ROUTES = `router.get("/me", getProfile)
router.get("/me/export", exportProfile)
router.delete("/me", deleteProfile)
`

const RIGHTS_DEFECT_ROUTES = `router.get("/me", getProfile)
router.patch("/me", updateProfile)
`

const RETENTION_MODEL = `model User {
  id String
  email String
  deleteAfter DateTime
}
`

const PII_MODEL_WITHOUT_RETENTION = `model User {
  id String
  email String
}
`

const SPECIAL_CLEAN_MODEL = `model MedicalRecord {
  id String
  healthData String
  biometricConsentAt DateTime
}
`

const SPECIAL_DEFECT_MODEL = `model MedicalRecord {
  id String
  healthData String
}
`

const MARKETING_CLEAN = `export async function sendNewsletter(subscriber: { email: string }) {
  const footer = "Unsubscribe: https://example.ru/unsubscribe"
  await mailer.send({ to: subscriber.email, subject: "Newsletter", footer })
}
`

const MARKETING_DEFECT = `export async function sendNewsletter(subscriber: { email: string }) {
  await mailer.send({ to: subscriber.email, subject: "Newsletter" })
}
`

const PII_LOG_CLEAN = `export function logEvent(event: string): void {
  console.log("event processed", event)
}
`

const PII_LOG_DEFECT = `export function auditLogin(user: { email: string; phone: string }) {
  console.log("login", user.email, user.phone)
}
`

const TLS_CLEAN = `DATABASE_URL=postgres://db.internal/app?sslmode=require
`

const TLS_DEFECT = `DATABASE_URL=postgres://db.internal/app?sslmode=disable
`

const YANDEX_TRACKER = `export const metrika = "https://mc.yandex.ru/metrika/tag.js"
`

const FOREIGN_TRACKER = `export const ga = "https://www.google-analytics.com/collect"
`

const FOREIGN_REGION = `resource "aws_db_instance" "main" {
  region = "eu-west-1"
}
`

const COOKIE_BANNER = `export function CookieBanner() {
  return <div>Cookie consent required</div>
}
`

export const LEGAL_CLEAN_CORPUS: readonly LegalCorpusCase[] = [
  {
    id: "legal-consent-clean",
    verdict: "clean",
    note: "controlled checkboxes, separate marketing consent, a withdrawal link and a complete policy",
    files: [
      { path: "src/components/ConsentForm.tsx", source: CONSENT_CLEAN },
      { path: "docs/privacy.md", source: POLICY },
    ],
  },
  {
    id: "legal-pii-logs-clean",
    verdict: "clean",
    note: "a log call that writes an event name, not personal data",
    files: [{ path: "src/log.ts", source: PII_LOG_CLEAN }],
  },
  {
    id: "legal-rights-clean",
    verdict: "clean",
    note: "self-service GET, export and DELETE routes plus a policy",
    files: [
      { path: "src/routes/account.ts", source: RIGHTS_ROUTES },
      { path: "docs/privacy.md", source: POLICY },
    ],
  },
  {
    id: "legal-localisation-clean",
    verdict: "clean",
    note: "RU-hosted analytics, a RU storage region and a cookie consent banner",
    files: [
      { path: "src/analytics.ts", source: YANDEX_TRACKER },
      { path: "src/components/CookieBanner.tsx", source: COOKIE_BANNER },
      { path: "infra/main.tf", source: 'resource "yandex_mdb_postgresql_cluster" "main" {\n  region = "ru-central1"\n}\n' },
    ],
  },
  {
    id: "legal-retention-clean",
    verdict: "clean",
    note: "a PII model with a declared deletion time and a policy",
    files: [
      { path: "src/models/user.ts", source: RETENTION_MODEL },
      { path: "docs/privacy.md", source: POLICY },
    ],
  },
  {
    id: "legal-policy-clean",
    verdict: "clean",
    note: "a complete policy next to a PII model with retention",
    files: [
      { path: "src/models/user.ts", source: RETENTION_MODEL },
      { path: "docs/privacy.md", source: POLICY },
    ],
  },
  {
    id: "legal-marketing-clean",
    verdict: "clean",
    note: "a newsletter send path with an unsubscribe footer",
    files: [{ path: "src/mail/newsletter.ts", source: MARKETING_CLEAN }],
  },
  {
    id: "legal-special-clean",
    verdict: "clean",
    note: "a medical model that carries a biometric consent field",
    files: [{ path: "src/models/medical.ts", source: SPECIAL_CLEAN_MODEL }],
  },
  {
    id: "legal-tls-clean",
    verdict: "clean",
    note: "a database URL that requires TLS",
    files: [{ path: "deploy/config.env", source: TLS_CLEAN }],
  },
  {
    id: "legal-single-line-consent-clean",
    verdict: "clean",
    note: "single-line JSX with an uncontrolled consent checkbox and a withdrawal link",
    files: [
      {
        path: "src/ConsentForm.tsx",
        source: `export const ConsentForm = () => <form><label><input type="checkbox" checked={accepted} /> I agree to personal data processing</label><a href="/withdraw">withdraw</a></form>
`,
      },
      { path: "docs/privacy.md", source: POLICY },
    ],
  },
  {
    id: "legal-single-line-jsx-clean",
    verdict: "clean",
    note: "single-line JSX with no consent and no tracker",
    files: [
      { path: "src/Home.tsx", source: `export const Home = () => <div>Hello</div>
` },
    ],
  },
  {
    id: "legal-protection-clean",
    verdict: "clean",
    note: "clean logs and a TLS-required connection in one project",
    files: [
      { path: "src/log.ts", source: PII_LOG_CLEAN },
      { path: "deploy/config.env", source: TLS_CLEAN },
    ],
  },
  {
    id: "legal-tls-regex-clean",
    verdict: "clean",
    note: "the TLS option name appears only inside a regex literal and a string evidence line",
    files: [
      {
        path: "src/infra/pattern.ts",
        source: `const PATTERN = /^\\s*insecureSkipVerify\\s*:\\s*true\\s*$/im
const evidence = ["insecureSkipVerify: true", "a detector's own evidence text"]
export { PATTERN, evidence }
`,
      },
    ],
  },
  {
    id: "legal-json-archive-clean",
    verdict: "clean",
    note: "a roadmap archive whose JSON string quotes the TLS option as prose, not as a setting",
    files: [
      {
        path: "docs/roadmap-finished.json",
        source: `{
  "features": [
    {
      "id": "balance",
      "notes": "\`rejectUnauthorized:false\` was a transport workaround, not a normal contract."
    }
  ]
}
`,
      },
    ],
  },
]

export const LEGAL_DEFECT_CORPUS: readonly LegalCorpusCase[] = [
  {
    id: "legal-consent-defect",
    verdict: "defect",
    note: "pre-checked consent bundling processing with marketing, and no withdrawal path",
    files: [
      { path: "src/components/ConsentForm.tsx", source: CONSENT_DEFECT },
      { path: "docs/privacy.md", source: POLICY },
    ],
    expectedRules: [
      "legal/consent-prechecked",
      "legal/consent-not-granular",
      "legal/consent-withdrawal-missing",
    ],
  },
  {
    id: "legal-pii-logs-defect",
    verdict: "defect",
    note: "email and phone written to a log call",
    files: [{ path: "src/auth/login.ts", source: PII_LOG_DEFECT }],
    expectedRules: ["legal/pii-in-logs"],
  },
  {
    id: "legal-rights-defect",
    verdict: "defect",
    note: "self-service profile routes with no delete and no export",
    files: [
      { path: "src/routes/account.ts", source: RIGHTS_DEFECT_ROUTES },
      { path: "docs/privacy.md", source: POLICY },
    ],
    expectedRules: ["legal/subject-delete-missing", "legal/subject-export-missing"],
  },
  {
    id: "legal-localisation-defect",
    verdict: "defect",
    note: "a foreign tracker without a cookie gate and a DB in eu-west-1",
    files: [
      { path: "src/analytics.ts", source: FOREIGN_TRACKER },
      { path: "infra/main.tf", source: FOREIGN_REGION },
    ],
    expectedRules: [
      "legal/cross-border-tracker",
      "legal/cookie-consent-missing",
      "legal/non-ru-data-region",
    ],
  },
  {
    id: "legal-retention-defect",
    verdict: "defect",
    note: "a PII model with no retention or purge rule",
    files: [
      { path: "src/models/user.ts", source: PII_MODEL_WITHOUT_RETENTION },
      { path: "docs/privacy.md", source: POLICY },
    ],
    expectedRules: ["legal/retention-missing"],
  },
  {
    id: "legal-policy-defect",
    verdict: "defect",
    note: "a policy that omits the operator, a contact and the DPO",
    files: [
      { path: "src/models/user.ts", source: RETENTION_MODEL },
      { path: "docs/privacy.md", source: PARTIAL_POLICY },
    ],
    expectedRules: ["legal/privacy-policy-incomplete"],
  },
  {
    id: "legal-policy-missing-defect",
    verdict: "defect",
    note: "personal data is modelled but the tree has no policy document",
    files: [{ path: "src/models/user.ts", source: RETENTION_MODEL }],
    expectedRules: ["legal/privacy-policy-missing"],
  },
  {
    id: "legal-marketing-defect",
    verdict: "defect",
    note: "a newsletter send path with no unsubscribe/opt-out",
    files: [{ path: "src/mail/newsletter.ts", source: MARKETING_DEFECT }],
    expectedRules: ["legal/marketing-opt-out-missing"],
  },
  {
    id: "legal-special-defect",
    verdict: "defect",
    note: "a medical model with no consent marker",
    files: [{ path: "src/models/medical.ts", source: SPECIAL_DEFECT_MODEL }],
    expectedRules: ["legal/special-category-consent-missing"],
  },
  {
    id: "legal-tls-defect",
    verdict: "defect",
    note: "a database URL with sslmode=disable",
    files: [{ path: "deploy/config.env", source: TLS_DEFECT }],
    expectedRules: ["legal/tls-disabled"],
  },
  {
    id: "legal-tls-regex-option-defect",
    verdict: "defect",
    note: "a regex literal does not hide a real rejectUnauthorized option on the next line",
    files: [
      {
        path: "src/infra/init.ts",
        source: `const PATTERN = /^\\s*insecureSkipVerify\\s*:\\s*true\\s*$/im
const init = { tls: { rejectUnauthorized: false } }
export { PATTERN, init }
`,
      },
    ],
    expectedRules: ["legal/tls-disabled"],
  },
  {
    id: "legal-json-tls-defect",
    verdict: "defect",
    note: "a JSON config whose rejectUnauthorized value is real, not quoted prose",
    files: [
      {
        path: "deploy/db.json",
        source: `{
  "database": { "rejectUnauthorized": false }
}
`,
      },
    ],
    expectedRules: ["legal/tls-disabled"],
  },
  {
    id: "legal-single-line-consent-defect",
    verdict: "defect",
    note: "single-line JSX with a pre-checked consent input must still be detected",
    files: [
      {
        path: "src/ConsentForm.tsx",
        source: `export const ConsentForm = () => <form><label><input type="checkbox" checked /> I agree to personal data processing</label><a href="/withdraw">withdraw</a></form>
`,
      },
      { path: "docs/privacy.md", source: POLICY },
    ],
    expectedRules: ["legal/consent-prechecked"],
  },
  {
    id: "legal-single-line-tracker-defect",
    verdict: "defect",
    note: "a tracker URL after a closing JSX tag on one line is still detected",
    files: [
      {
        path: "src/Home.tsx",
        source: `export const Home = () => <div>hi</div><script src="https://www.google-analytics.com/analytics.js" /></a>
`,
      },
      { path: "src/CookieBanner.tsx", source: COOKIE_BANNER },
    ],
    expectedRules: ["legal/cross-border-tracker"],
  },
  {
    id: "legal-quoted-url-tls-defect",
    verdict: "defect",
    note: "a quoted connection string with sslmode=disable is a real value, not prose",
    files: [
      {
        path: "src/db.ts",
        source: `export const url = "postgres://db.internal/app?sslmode=disable"
`,
      },
    ],
    expectedRules: ["legal/tls-disabled"],
  },
  {
    id: "legal-protection-defect",
    verdict: "defect",
    note: "PII in logs and a TLS-disabled connection in one project",
    files: [
      { path: "src/auth/login.ts", source: PII_LOG_DEFECT },
      { path: "deploy/config.env", source: TLS_DEFECT },
    ],
    expectedRules: ["legal/pii-in-logs", "legal/tls-disabled"],
  },
]

export const LEGAL_CORPUS: readonly LegalCorpusCase[] = [...LEGAL_CLEAN_CORPUS, ...LEGAL_DEFECT_CORPUS]
