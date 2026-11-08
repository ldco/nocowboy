/**
 * PII handling checks (152-ФЗ ст. 10, 19).
 *
 * Two lexical facts are provable: a PII-named value is passed to a log/print
 * call, and a schema declares special-category fields without a consent marker.
 * Purpose and minimisation are not provable here; they belong to the semantic
 * pass (`semantic.ts`).
 */

import { LEGAL_RULE_IDS } from "./catalog"
import {
  codeOf,
  LOG_CALL,
  PII_FIELD,
  PII_VALUE,
  callArguments,
  excerpt,
  findAll,
  isDocPath,
  legalFinding,
  lines,
  maskStrings,
  normalizePath,
  type LegalCheckOutput,
  type LegalFile,
} from "./patterns"

/** A PII-named value inside a log call is written to persistent logs. */
export function scanPiiInLogs(files: readonly LegalFile[]): LegalCheckOutput {
  const findings = []
  const filesWithLogs = new Set<string>()
  for (const file of files) {
    if (isDocPath(file.path)) continue
    if (!/console|logger|logging|\blog\b|print|println|tracing/i.test(file.source)) continue
    const path = normalizePath(file.path)
    const code = codeOf(file)
    for (const call of findAll(code, LOG_CALL)) {
      const open = code.indexOf("(", call.index)
      if (open === -1 || open - call.index > 60) continue
      filesWithLogs.add(path)
      const args = maskStrings(callArguments(code, open))
      const match = PII_VALUE.exec(args)
      if (!match) continue
      findings.push(
        legalFinding({
          ruleId: LEGAL_RULE_IDS.piiInLogs,
          path,
          line: call.line,
          symbol: `pii-in-logs:${match[0].replace(/\s+/g, "").toLowerCase()}`,
          severity: "error",
          confidence: "confirmed",
          detail: excerpt(call.text),
          evidence: [`argument reads PII-named value ${match[0].trim()}`],
          message: `personal data (${match[0].trim()}) is written to a log`,
        }),
      )
    }
  }
  return { findings, files: filesWithLogs.size }
}

const SCHEMA_CONTEXT =
  /(?:CREATE\s+TABLE|\bmodel\s+\w+|\bschema\s+\w+|\binterface\s+\w+|\bclass\s+\w+|\bstruct\s+\w+|type\s+\w+\s*=\s*\{)/i

export interface PiiSchemaHit {
  path: string
  line: number
  field: string
}

/**
 * The first PII-named field in each schema/model file. A bare PII token in an
 * unrelated file (a log message, a translation) is not a schema.
 */
export function piiSchemaHits(files: readonly LegalFile[]): PiiSchemaHit[] {
  const hits: PiiSchemaHit[] = []
  for (const file of files) {
    if (isDocPath(file.path)) continue
    if (!/(?:email|phone|passport|snils|\binn\b|password|card|birth|dob|address|full_?name|first_?name|last_?name|tax|iban|bank)/i.test(file.source)) continue
    const code = codeOf(file)
    if (!SCHEMA_CONTEXT.test(code)) continue
    const path = normalizePath(file.path)
    for (const entry of lines(code)) {
      const match = PII_FIELD.exec(maskStrings(entry.text))
      if (!match) continue
      hits.push({ path, line: entry.line, field: match[0].trim() })
      break
    }
  }
  return hits
}

/**
 * A special-category *field declaration*: the token followed by a separator and
 * a type. A prose word, a log message or a class name (`Healthy`, `health.ts`)
 * is not a field; matching identifiers alone flooded the repository scan.
 */
const SPECIAL_FIELD =
  /\b(?:biometric|biometr|health|medical|diagnosis|religion|religious|nationality|ethnic|political|sexual|genetic|criminal)\w*\s*(?:[?:]\s*|\s+(?:string|number|boolean|text|varchar|char|integer|bigint|int|float|double|decimal|datetime|timestamp|date|numeric|uuid|json|jsonb|bytea|bytes|longtext|blob|bool)\b)/i

const CONSENT_MARKER =
  /(?:соглас|consent|explicitConsent|biometricConsent|parentalConsent|specialCategoryConsent)/i

/**
 * `health` is also a liveness/status word (`healthy: boolean`, a health-check
 * endpoint). A health field counts only next to a medical term in the same
 * file; other tokens (biometric, diagnosis, religion, …) are specific enough.
 */
const MEDICAL_COMPANION =
  /(?:patient|medical|diagnosis|clinic|doctor|disease|treatment|biometric|allerg|prescription|blood|genetic|religion|nationality|ethnic|political|sexual|criminal)/i

/** Special-category fields without an explicit-consent marker (ст. 10, 11). */
export function scanSpecialCategoryConsent(files: readonly LegalFile[]): LegalCheckOutput {
  const findings = []
  let examined = 0
  for (const file of files) {
    if (isDocPath(file.path)) continue
    if (!/(?:biometric|biometr|health|medical|diagnosis|religion|religious|nationality|ethnic|political|sexual|genetic|criminal)/i.test(file.source)) continue
    const code = codeOf(file)
    if (!SCHEMA_CONTEXT.test(code)) continue
    examined++
    if (CONSENT_MARKER.test(code)) continue
    const path = normalizePath(file.path)
    for (const entry of lines(code)) {
      const match = SPECIAL_FIELD.exec(maskStrings(entry.text))
      if (!match) continue
      if (/^health/i.test(match[0]) && !MEDICAL_COMPANION.test(code)) continue
      findings.push(
        legalFinding({
          ruleId: LEGAL_RULE_IDS.specialCategoryConsentMissing,
          path,
          line: entry.line,
          symbol: `special-category:${match[0].toLowerCase()}`,
          severity: "warning",
          confidence: "hypothesis",
          detail: excerpt(entry.text),
          evidence: ["the schema has no explicit/special-category consent field"],
          message: `special-category data (${match[0]}) has no explicit consent marker`,
        }),
      )
      break
    }
  }
  return { findings, files: examined }
}
