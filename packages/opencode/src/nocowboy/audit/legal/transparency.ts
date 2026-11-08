/**
 * Transparency and marketing checks (152-ФЗ ст. 9, 18.1; 38-ФЗ ст. 18).
 *
 * A privacy policy is a document, so its presence and completeness are
 * provable. Whether the text is legally sufficient is not: the check only
 * proves that the operator, a contact and a responsible person are named.
 * Marketing opt-out is a project-level signal: the send path may rely on an
 * unsubscribe service outside the audited tree.
 */

import { LEGAL_RULE_IDS } from "./catalog"
import { consentControls } from "./consent"
import { piiSchemaHits } from "./pii"
import {
  codeOf,
  excerpt,
  findAll,
  fileCount,
  legalFinding,
  isDocPath,
  lines,
  normalizePath,
  type LegalCheckOutput,
  type LegalFile,
} from "./patterns"
import { subjectRouteHits } from "./subject"

const POLICY_PHRASE = /(?:политик[аи]\s+конфиденциальности|privacy\s+policy)/i
const POLICY_PATH = /(?:^|\/)(?:privacy|policy|политик|personal[-_]?data|персональн)/i
const POLICY_HEADING = /^\s{0,3}#{1,6}\s*(?:privacy\s+policy|политика\s+конфиденциальности)/i
const PERSONAL_DATA_PHRASE = /(?:персональн|personal\s+data)/i
const OPERATOR = /(?:оператор|operator)/i
const CONTACT = /(?:@[\w.-]+\.\w+|\bтелефон\b|\bphone\b|\bадрес\b|\baddress\b)/i
const DPO = /(?:ответственн[а-я]*\s+за\s+организацию\s+обработки|\bдпо\b|\bdpo\b|data\s+protection\s+officer)/i

export interface PolicyDoc {
  path: string
  line: number
  source: string
}

/** Documents that present themselves as a privacy policy. */
export function policyDocHits(files: readonly LegalFile[]): PolicyDoc[] {
  const docs: PolicyDoc[] = []
  for (const file of files) {
    if (!isDocPath(file.path)) continue
    const path = normalizePath(file.path)
    const heading = lines(file.source).slice(0, 20).some((entry) => POLICY_HEADING.test(entry.text))
    if (!POLICY_PATH.test(path) && !heading) continue
    if (!POLICY_PHRASE.test(file.source) || !PERSONAL_DATA_PHRASE.test(file.source)) continue
    const first = lines(file.source).find((entry) => POLICY_PHRASE.test(entry.text))
    docs.push({ path, line: first?.line ?? 1, source: file.source })
  }
  return docs
}

/** Files that prove personal data is actually processed. */
export function piiSignalPaths(files: readonly LegalFile[]): string[] {
  const paths = new Set<string>()
  for (const control of consentControls(files)) paths.add(control.path)
  for (const hit of piiSchemaHits(files)) paths.add(hit.path)
  for (const route of subjectRouteHits(files)) paths.add(route.path)
  return [...paths].sort()
}

/** A personal-data surface exists and no policy document was found (ст. 18.1). */
export function scanPrivacyPolicyMissing(files: readonly LegalFile[]): LegalCheckOutput {
  const signals = piiSignalPaths(files)
  if (signals.length === 0) return { findings: [], files: 0 }
  if (policyDocHits(files).length > 0) return { findings: [], files: signals.length }
  const first = signals[0]
  if (!first) return { findings: [], files: signals.length }
  return {
    findings: [
      legalFinding({
        ruleId: LEGAL_RULE_IDS.privacyPolicyMissing,
        path: first,
        line: 1,
        symbol: "privacy-policy",
        severity: "warning",
        confidence: "hypothesis",
        detail: "personal-data surface without a policy document",
        evidence: [`PII surface: ${signals.join(", ")}`, "no privacy-policy document found in the audited tree"],
        message: "personal data is processed but no privacy policy was found",
      }),
    ],
    files: signals.length,
  }
}

/** A policy exists but omits the operator, a contact or the responsible person (ст. 18.1, 22). */
export function scanPrivacyPolicyIncomplete(files: readonly LegalFile[]): LegalCheckOutput {
  const policies = policyDocHits(files)
  if (policies.length === 0) return { findings: [], files: 0 }
  const findings = []
  for (const policy of policies) {
    const missing: string[] = []
    if (!OPERATOR.test(policy.source)) missing.push("operator")
    if (!CONTACT.test(policy.source)) missing.push("contact")
    if (!DPO.test(policy.source)) missing.push("responsible-person/DPO")
    if (missing.length === 0) continue
    findings.push(
      legalFinding({
        ruleId: LEGAL_RULE_IDS.privacyPolicyIncomplete,
        path: policy.path,
        line: policy.line,
        symbol: "privacy-policy-incomplete",
        severity: "warning",
        confidence: "hypothesis",
        detail: excerpt(policy.source),
        evidence: [`policy omits: ${missing.join(", ")}`],
        message: `privacy policy omits ${missing.join(", ")}`,
      }),
    )
  }
  return { findings, files: policies.length }
}

const MARKETING_SEND =
  /(?:sendEmail|sendMail|send_mail|mailer\.|ses\.sendEmail|SESClient|sendMarketing|Mailgun|SendGrid|postmark|nodemailer)/i

const MARKETING_CONTEXT = /(?:marketing|newsletter|promo|рассылк|реклам|subscriber)/i

const OPT_OUT = /(?:unsubscribe|отписаться|отказ[а-я]*\s+от\s+рассылк|opt-out|optOut|list-unsubscribe)/i

/** A marketing send path exists and no opt-out marker appears anywhere. */
export function scanMarketingOptOut(files: readonly LegalFile[]): LegalCheckOutput {
  const candidates = files.filter((file) => {
    if (isDocPath(file.path)) return false
    if (!MARKETING_SEND.test(file.source) || !MARKETING_CONTEXT.test(file.source)) return false
    const code = codeOf(file)
    return MARKETING_SEND.test(code) && MARKETING_CONTEXT.test(code)
  })
  if (candidates.length === 0) return { findings: [], files: 0 }
  if (files.some((file) => OPT_OUT.test(file.source) && OPT_OUT.test(codeOf(file)))) {
    return { findings: [], files: candidates.length }
  }
  const findings = []
  for (const file of candidates) {
    const path = normalizePath(file.path)
    const match = findAll(codeOf(file), MARKETING_SEND)[0]
    if (!match) continue
    findings.push(
      legalFinding({
        ruleId: LEGAL_RULE_IDS.marketingOptOutMissing,
        path,
        line: match.line,
        symbol: "marketing-opt-out",
        severity: "warning",
        confidence: "hypothesis",
        detail: excerpt(match.text),
        evidence: ["no unsubscribe/opt-out marker in the audited tree"],
        message: "marketing messages are sent without a visible opt-out",
      }),
    )
  }
  return { findings, files: fileCount(candidates.map((file) => file.path)) }
}
