/**
 * Trust-boundary validation for findings entering from outside the process
 * (CLI input files, cached results). A malformed finding must fail loudly
 * instead of producing an invalid report.
 *
 * Each field is checked by its own predicate and the guard folds over them: the
 * guard stays readable and its cyclomatic complexity stays low, which the
 * structure rule now refuses to let grow.
 */

import {
  AUDIT_FINDING_FIELDS,
  AUDIT_FINDING_OPTIONAL_FIELDS,
  FINDING_CONFIDENCES,
  FINDING_DETECTORS,
  FINDING_SEVERITIES,
  ID_PREFIX,
  REQUIREMENT_ID_PATTERN,
  AuditFindingError,
  type AuditFinding,
} from "./finding-contract"

type Shape = Record<string, unknown>

const ALLOWED_KEYS = new Set<string>([...AUDIT_FINDING_FIELDS, ...AUDIT_FINDING_OPTIONAL_FIELDS])

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== ""
}

function isMemberOf(allowed: readonly string[], value: unknown): boolean {
  return typeof value === "string" && allowed.includes(value)
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every((item) => isNonEmptyString(item))
}

function isPositiveInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 1
}

function isOptionalCount(value: unknown): boolean {
  if (value === undefined) return true
  return typeof value === "number" && Number.isInteger(value) && value >= 0
}

function isOptionalRequirement(value: unknown): boolean {
  if (value === undefined) return true
  return typeof value === "string" && REQUIREMENT_ID_PATTERN.test(value)
}

const CHECKS: readonly ((finding: Shape) => boolean)[] = [
  (finding) => isNonEmptyString(finding.id) && finding.id.startsWith(ID_PREFIX),
  (finding) => isNonEmptyString(finding.language),
  (finding) => isNonEmptyString(finding.ruleId),
  (finding) => typeof finding.ruleVersion === "string",
  (finding) => isMemberOf(FINDING_SEVERITIES, finding.severity),
  (finding) => isMemberOf(FINDING_CONFIDENCES, finding.confidence),
  (finding) => isMemberOf(FINDING_DETECTORS, finding.detector),
  (finding) => isNonEmptyString(finding.path),
  (finding) => isPositiveInteger(finding.line),
  (finding) => isStringList(finding.evidence),
  (finding) => typeof finding.repro === "string",
  (finding) => isNonEmptyString(finding.message),
  (finding) => isOptionalRequirement(finding.requirementId),
  (finding) => isOptionalCount(finding.value),
]

/**
 * Runtime guard for findings entering from outside the process. A malformed
 * finding fails validation instead of producing an invalid report.
 */
export function isAuditFinding(value: unknown): value is AuditFinding {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const finding = value as Shape
  for (const key of Object.keys(finding)) if (!ALLOWED_KEYS.has(key)) return false
  return CHECKS.every((check) => check(finding))
}

/** Validate an already-parsed findings payload (array or `{ findings: [...] }`). */
export function parseFindingsValue(data: unknown): AuditFinding[] {
  const list = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as { findings?: unknown }).findings)
      ? (data as { findings: unknown[] }).findings
      : undefined
  if (!list) throw new AuditFindingError('expected a JSON array or an object with a "findings" array')
  return list.map((item, index) => {
    if (!isAuditFinding(item)) throw new AuditFindingError(`invalid audit finding at index ${index}`)
    return item
  })
}

/**
 * Parse a findings payload: either a JSON array or `{ "findings": [...] }`.
 * Used by `nocowboy audit report --input <file>`.
 */
export function parseFindings(json: string): AuditFinding[] {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new AuditFindingError(`invalid findings JSON: ${reason}`)
  }
  return parseFindingsValue(data)
}
