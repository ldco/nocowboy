/**
 * Consent and cookie checks (152-ФЗ ст. 9).
 *
 * Deterministic facts: a consent control rendered checked, one control that
 * bundles processing with advertising, a tracker with no consent gate. The
 * absence of a withdrawal path is a project-level conclusion, so it is a
 * hypothesis: the operator may offer it outside the audited tree.
 */

import { LEGAL_RULE_IDS } from "./catalog"
import {
  codeOf,
  excerpt,
  findAll,
  fileCount,
  isUiPath,
  legalFinding,
  normalizePath,
  type LegalCheckOutput,
  type LegalFile,
} from "./patterns"
import { trackerHits } from "./protection"

const CONSENT_KEYWORD =
  /(?:соглас|соглаш|consent|персональн|personal\s+data|обработк[аи]\s+персональн|политик[аи]\s+конфиденциальности|privacy\s+policy)/i

const PERSONAL_DATA_KEYWORD =
  /(?:персональн|personal\s+data|обработк[аи]\s+персональн|политик[аи]\s+конфиденциальности|privacy\s+policy)/i

const MARKETING_KEYWORD = /(?:реклам|маркетинг|marketing|рассылк|newsletter|\bпромо|\bpromo|\bакци)/i

const WITHDRAWAL_KEYWORD =
  /(?:отзыв|отозвать|withdraw|revoke|отказ[а-я]*\s+от\s+соглас|удал[а-я]*\s+(?:соглас|персональн))/i

const CHECKBOX = /<(?:input\b[^>]*type\s*=\s*["']checkbox["'][^>]*|Checkbox\b[^>]*)>/gi

const CHECKBOX_COUNT = /(?:type\s*=\s*["']checkbox["']|<Checkbox\b)/gi

export interface ConsentControl {
  path: string
  line: number
  index: number
  tag: string
}

/**
 * Consent controls in UI files. A checkbox counts only when a consent keyword
 * sits in the surrounding label/window, so a "remember me" box is not consent.
 */
export function consentControls(files: readonly LegalFile[]): ConsentControl[] {
  const controls: ConsentControl[] = []
  for (const file of files) {
    if (!isUiPath(file.path)) continue
    const path = normalizePath(file.path)
    const code = codeOf(file)
    for (const match of findAll(code, CHECKBOX)) {
      const start = match.index
      const end = start + match.text.length
      const window = code.slice(Math.max(0, start - 400), Math.min(code.length, end + 400))
      if (!CONSENT_KEYWORD.test(window)) continue
      controls.push({ path, line: match.line, index: start, tag: match.text })
    }
  }
  return controls
}

const PRECHECKED_PATTERNS: readonly RegExp[] = [
  /\sdefaultChecked\s*=\s*\{\s*true\s*\}/,
  /\sdefaultChecked(?=[\s/>])/,
  /\schecked\s*=\s*\{\s*true\s*\}/,
  /\schecked(?=[\s/>])/,
  /\schecked\s*=\s*["']?checked["']?/,
]

/** A consent control rendered checked by default is invalid consent. */
export function scanConsentPrechecked(files: readonly LegalFile[]): LegalCheckOutput {
  const controls = consentControls(files)
  const findings = controls
    .filter((control) => PRECHECKED_PATTERNS.some((pattern) => pattern.test(control.tag)))
    .map((control) =>
      legalFinding({
        ruleId: LEGAL_RULE_IDS.consentPrechecked,
        path: control.path,
        line: control.line,
        symbol: "consent-prechecked",
        severity: "error",
        confidence: "confirmed",
        detail: excerpt(control.tag),
        evidence: ["consent must be a deliberate action; a pre-checked box does not express a valid agreement"],
        message: "consent checkbox is pre-checked by default",
      }),
    )
  return { findings, files: fileCount(controls.map((control) => control.path)) }
}

/**
 * One checkbox whose label covers both personal-data processing and
 * advertising/newsletters. Lines with two checkboxes are skipped: the label
 * boundary is ambiguous, and a guess here is a false positive.
 */
export function scanConsentGranularity(files: readonly LegalFile[]): LegalCheckOutput {
  const findings = []
  let examined = 0
  for (const file of files) {
    if (!isUiPath(file.path)) continue
    const path = normalizePath(file.path)
    const code = codeOf(file)
    let fileExamined = false
    for (const control of findAll(code, CHECKBOX_COUNT)) {
      // The label may follow the input on later lines; bound the window at the
      // next checkbox so two legitimate checkboxes are never read as one.
      const rest = code.slice(control.index, control.index + 400)
      const nextBox = rest.slice(control.text.length).search(CHECKBOX_COUNT)
      const block = nextBox === -1 ? rest : rest.slice(0, control.text.length + nextBox)
      if (!PERSONAL_DATA_KEYWORD.test(block) || !MARKETING_KEYWORD.test(block)) continue
      fileExamined = true
      findings.push(
        legalFinding({
          ruleId: LEGAL_RULE_IDS.consentNotGranular,
          path,
          line: control.line,
          symbol: "consent-not-granular",
          severity: "warning",
          confidence: "confirmed",
          detail: excerpt(block),
          evidence: ["processing consent and marketing consent must be separate, independently refusable actions"],
          message: "one consent control bundles personal-data processing and marketing",
        }),
      )
    }
    if (fileExamined) examined++
  }
  return { findings, files: examined }
}

/**
 * A consent control exists and no withdrawal/revocation marker appears in the
 * audited tree. The marker may live in a policy or a support process outside
 * the tree, so the finding is a hypothesis.
 */
export function scanConsentWithdrawal(files: readonly LegalFile[]): LegalCheckOutput {
  const controls = consentControls(files)
  const consentFiles = [...new Set(controls.map((control) => control.path))]
  if (consentFiles.length === 0) return { findings: [], files: 0 }
  const hasWithdrawal = files.some(
    (file) => WITHDRAWAL_KEYWORD.test(file.source) && WITHDRAWAL_KEYWORD.test(codeOf(file)),
  )
  if (hasWithdrawal) return { findings: [], files: consentFiles.length }
  const firstByFile = new Map<string, ConsentControl>()
  for (const control of controls) if (!firstByFile.has(control.path)) firstByFile.set(control.path, control)
  const findings = [...firstByFile.values()].map((control) =>
    legalFinding({
      ruleId: LEGAL_RULE_IDS.consentWithdrawalMissing,
      path: control.path,
      line: control.line,
      symbol: "consent-withdrawal",
      severity: "warning",
      confidence: "hypothesis",
      detail: excerpt(control.tag),
      evidence: [`no withdrawal/revocation marker in ${files.length} audited file(s)`],
      message: "consent is collected but no withdrawal path is visible in the audited tree",
    }),
  )
  return { findings, files: consentFiles.length }
}

const COOKIE_CONSENT_KEYWORD =
  /(?:cookie[-_\s]?consent|cookieConsent|CookieBanner|cookie\s+banner|useCookieConsent|принять\s+cookie|файлы\s+cookie|cookie\s+policy|политик[аи]\s+cookie)/i

/** A tracker runs and the tree has no cookie-consent component or state. */
export function scanCookieConsent(files: readonly LegalFile[]): LegalCheckOutput {
  const hits = trackerHits(files)
  if (hits.length === 0) return { findings: [], files: 0 }
  const trackerFiles = [...new Set(hits.map((hit) => hit.path))]
  const hasConsent = files.some(
    (file) => COOKIE_CONSENT_KEYWORD.test(file.source) && COOKIE_CONSENT_KEYWORD.test(codeOf(file)),
  )
  if (hasConsent) return { findings: [], files: trackerFiles.length }
  const firstByFile = new Map<string, (typeof hits)[number]>()
  for (const hit of hits) if (!firstByFile.has(hit.path)) firstByFile.set(hit.path, hit)
  const findings = [...firstByFile.values()].map((hit) =>
    legalFinding({
      ruleId: LEGAL_RULE_IDS.cookieConsentMissing,
      path: hit.path,
      line: hit.line,
      symbol: `cookie-consent:${hit.spec.id}`,
      severity: "warning",
      confidence: "hypothesis",
      detail: `${hit.spec.label} tracker ${hit.spec.literal}`,
      evidence: ["no cookie banner, consent state or consent component found in the audited tree"],
      message: `cookies/trackers (${hit.spec.label}) load without a visible consent gate`,
    }),
  )
  return { findings, files: trackerFiles.length }
}
