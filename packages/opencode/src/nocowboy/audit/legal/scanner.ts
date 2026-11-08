/**
 * Legal-domain runner.
 *
 * It executes every deterministic check once, records what each check examined
 * (an empty scope is `empty`, never a clean pass), and derives the manual
 * controls from attestations. A control without a valid attestation is
 * `unchecked`: organisational facts are never inferred from code.
 *
 * The result is not merged into the main finding stream. It is a separate
 * report section with its own split between code/config evidence and
 * lawyer/DPO attestations.
 */

import { loadContractTree } from "../contract/files"
import { dedupeFindings, type AuditFinding } from "../finding"
import {
  LEGAL_CATEGORIES,
  LEGAL_DISCLAIMER,
  LEGAL_MANUAL_CONTROLS,
  LEGAL_RULES,
  LEGAL_RULE_IDS,
  type LegalCategoryId,
  type LegalCategory,
  type LegalManualControl,
} from "./catalog"
import { scanConsentGranularity, scanConsentPrechecked, scanConsentWithdrawal, scanCookieConsent } from "./consent"
import { normalizePath, type LegalCheckOutput, type LegalFile } from "./patterns"
import { scanPiiInLogs, scanSpecialCategoryConsent } from "./pii"
import { scanCrossBorderTracker, scanForeignRegion, scanTlsDisabled } from "./protection"
import { scanRetention, scanSubjectDelete, scanSubjectExport } from "./subject"
import { scanMarketingOptOut, scanPrivacyPolicyIncomplete, scanPrivacyPolicyMissing } from "./transparency"

/** Extra extensions the legal walker reads beside source and manifests. */
const LEGAL_EXTENSIONS: readonly string[] = [
  "md",
  "markdown",
  "rst",
  "txt",
  "html",
  "htm",
  "vue",
  "svelte",
  "php",
  "erb",
  "ejs",
  "json",
  "yaml",
  "yml",
  "toml",
  "tf",
  "tfvars",
  "ini",
  "conf",
  "properties",
  "sql",
  "env",
]

interface LegalCheck {
  ruleId: string
  run: (files: readonly LegalFile[]) => LegalCheckOutput
}

const CHECKS: readonly LegalCheck[] = [
  { ruleId: LEGAL_RULE_IDS.consentPrechecked, run: scanConsentPrechecked },
  { ruleId: LEGAL_RULE_IDS.consentNotGranular, run: scanConsentGranularity },
  { ruleId: LEGAL_RULE_IDS.consentWithdrawalMissing, run: scanConsentWithdrawal },
  { ruleId: LEGAL_RULE_IDS.piiInLogs, run: scanPiiInLogs },
  { ruleId: LEGAL_RULE_IDS.subjectDeleteMissing, run: scanSubjectDelete },
  { ruleId: LEGAL_RULE_IDS.subjectExportMissing, run: scanSubjectExport },
  { ruleId: LEGAL_RULE_IDS.nonRuDataRegion, run: scanForeignRegion },
  { ruleId: LEGAL_RULE_IDS.crossBorderTracker, run: scanCrossBorderTracker },
  { ruleId: LEGAL_RULE_IDS.cookieConsentMissing, run: scanCookieConsent },
  { ruleId: LEGAL_RULE_IDS.retentionMissing, run: scanRetention },
  { ruleId: LEGAL_RULE_IDS.tlsDisabled, run: scanTlsDisabled },
  { ruleId: LEGAL_RULE_IDS.privacyPolicyMissing, run: scanPrivacyPolicyMissing },
  { ruleId: LEGAL_RULE_IDS.privacyPolicyIncomplete, run: scanPrivacyPolicyIncomplete },
  { ruleId: LEGAL_RULE_IDS.marketingOptOutMissing, run: scanMarketingOptOut },
  { ruleId: LEGAL_RULE_IDS.specialCategoryConsentMissing, run: scanSpecialCategoryConsent },
]

export interface LegalAttestation {
  /** Manual control id from `LEGAL_MANUAL_CONTROLS`. */
  controlId: string
  /** Who signs: role or name of the lawyer/DPO. */
  witness: string
  /** ISO date `YYYY-MM-DD`. */
  date: string
  /** Order number, registry entry or document path that proves the fact. */
  reference: string
}

export interface LegalRejectedAttestation {
  controlId: string
  reason: string
}

export interface LegalCheckCoverage {
  ruleId: string
  article: string
  status: "checked" | "empty"
  files: number
  findings: number
}

export interface LegalControlStatus {
  id: string
  title: string
  article: string
  category: LegalCategoryId
  status: "checked" | "unchecked"
  reason?: string
  attestation?: LegalAttestation
}

export interface LegalCategoryReport {
  id: LegalCategoryId
  title: string
  articles: string
  checks: readonly string[]
  manual: readonly string[]
  findings: number
  awaiting: number
}

export interface LegalResult {
  findings: AuditFinding[]
  checks: LegalCheckCoverage[]
  controls: LegalControlStatus[]
  categories: LegalCategoryReport[]
  rejectedAttestations: LegalRejectedAttestation[]
  disclaimer: string
  /** Rules proven silent on this domain's clean corpus. */
  blocking: readonly string[]
  stats: { files: number; findings: number; checkedControls: number; uncheckedControls: number }
}

export interface LegalScanOptions {
  /** Dated attestations from the operator's lawyer/DPO. */
  attestations?: readonly LegalAttestation[]
}

export interface LegalAuditOptions extends LegalScanOptions {
  /** Restrict the walk to these repository-relative paths. */
  files?: readonly string[]
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

/**
 * A real calendar date in `YYYY-MM-DD`, not `Date.parse`'s normalization:
 * `2026-02-30` must not silently become March 2.
 */
function parseIsoDate(value: string): number | undefined {
  const match = ISO_DATE.exec(value)
  if (!match) return undefined
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined
  return date.getTime()
}

/**
 * Validate one attestation. Reads fields defensively: a value from JSON (a
 * trust boundary) may be missing or not a string, and a malformed attestation
 * must be rejected, never crash the report.
 */
export function attestationProblem(attestation: LegalAttestation, now = Date.now()): string | undefined {
  if (!text(attestation.controlId)) return "attestation requires a controlId"
  if (!text(attestation.witness)) return "attestation requires a witness"
  const date = text(attestation.date)
  if (!ISO_DATE.test(date)) return "attestation date must be YYYY-MM-DD"
  const parsed = parseIsoDate(date)
  if (parsed === undefined) return "attestation date is not a real calendar date"
  if (parsed > now) return "attestation date cannot be in the future"
  if (!text(attestation.reference)) return "attestation requires a reference (order, registry entry or document)"
  return undefined
}

function requiredString(record: Record<string, unknown>, key: string, index: number): string {
  const value = record[key]
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`legal attestation ${index} requires a non-empty string "${key}"`)
  }
  return value.trim()
}

/**
 * Parse a trust-boundary payload: a JSON array of attestations or an object
 * with an `attestations` array. Shape and date are validated here; unknown
 * control ids and duplicates are reported by `analyzeLegalFiles`, so the report
 * can show why an attestation did not count.
 */
export function parseLegalAttestations(value: unknown): LegalAttestation[] {
  const list = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.attestations)
      ? value.attestations
      : undefined
  if (!list) throw new Error('legal attestations must be an array or an object with an "attestations" array')
  return list.map((item, index) => {
    if (!isRecord(item)) throw new Error(`legal attestation ${index} must be an object`)
    const attestation: LegalAttestation = {
      controlId: requiredString(item, "controlId", index),
      witness: requiredString(item, "witness", index),
      date: requiredString(item, "date", index),
      reference: requiredString(item, "reference", index),
    }
    const problem = attestationProblem(attestation)
    if (problem) throw new Error(`legal attestation ${index} (${attestation.controlId}): ${problem}`)
    return attestation
  })
}

/** Parse attestation JSON text; the message names the input, not a stack trace. */
export function parseLegalAttestationText(source: string): LegalAttestation[] {
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`legal attestations are not valid JSON: ${reason}`)
  }
  return parseLegalAttestations(value)
}

interface ControlIndex {
  controls: LegalControlStatus[]
  rejected: LegalRejectedAttestation[]
}

function buildControls(attestations: readonly LegalAttestation[]): ControlIndex {
  const byId = new Map<string, LegalManualControl>(LEGAL_MANUAL_CONTROLS.map((control) => [control.id, control]))
  const applied = new Map<string, LegalAttestation>()
  const rejected: LegalRejectedAttestation[] = []
  for (const attestation of attestations) {
    const controlId = text(attestation.controlId)
    if (!byId.has(controlId)) {
      rejected.push({ controlId, reason: "unknown manual control id" })
      continue
    }
    if (applied.has(controlId)) {
      rejected.push({ controlId, reason: "duplicate attestation; the first one is used" })
      continue
    }
    const problem = attestationProblem(attestation)
    if (problem) {
      rejected.push({ controlId, reason: problem })
      continue
    }
    applied.set(controlId, { ...attestation, controlId })
  }
  const controls = LEGAL_MANUAL_CONTROLS.map((control): LegalControlStatus => {
    const attestation = applied.get(control.id)
    if (attestation) {
      return {
        id: control.id,
        title: control.title,
        article: control.article,
        category: control.category,
        status: "checked",
        attestation,
      }
    }
    return {
      id: control.id,
      title: control.title,
      article: control.article,
      category: control.category,
      status: "unchecked",
      reason: "no attestation: witness, date and reference are required",
    }
  })
  return { controls, rejected }
}

function buildCategories(findings: readonly AuditFinding[], controls: readonly LegalControlStatus[]): LegalCategoryReport[] {
  return LEGAL_CATEGORIES.map((category: LegalCategory) => {
    const checks = new Set(category.checks)
    const manual = new Set(category.manual)
    return {
      id: category.id,
      title: category.title,
      articles: category.articles,
      checks: category.checks,
      manual: category.manual,
      findings: findings.filter((finding) => checks.has(finding.ruleId)).length,
      awaiting: controls.filter((control) => manual.has(control.id) && control.status === "unchecked").length,
    }
  })
}

/** Analyze in-memory files: the test and corpus seam. */
export function analyzeLegalFiles(files: readonly LegalFile[], options: LegalScanOptions = {}): LegalResult {
  const normalized: LegalFile[] = files.map((file) => ({ path: normalizePath(file.path), source: file.source }))
  const findings: AuditFinding[] = []
  const checks: LegalCheckCoverage[] = []
  for (const check of CHECKS) {
    const output = check.run(normalized)
    findings.push(...output.findings)
    const rule = LEGAL_RULES.find((entry) => entry.id === check.ruleId)
    checks.push({
      ruleId: check.ruleId,
      article: rule?.article ?? "n/a",
      status: output.files > 0 ? "checked" : "empty",
      files: output.files,
      findings: output.findings.length,
    })
  }
  const unique = dedupeFindings(findings).sort(
    (left, right) =>
      left.ruleId.localeCompare(right.ruleId) || left.path.localeCompare(right.path) || left.line - right.line,
  )
  const { controls, rejected } = buildControls(options.attestations ?? [])
  const categories = buildCategories(unique, controls)
  const checkedControls = controls.filter((control) => control.status === "checked").length
  return {
    findings: unique,
    checks,
    controls,
    categories,
    rejectedAttestations: rejected,
    disclaimer: LEGAL_DISCLAIMER,
    blocking: LEGAL_RULES.filter((rule) => rule.blockingEligible === true).map((rule) => rule.id),
    stats: {
      files: normalized.length,
      findings: unique.length,
      checkedControls,
      uncheckedControls: controls.length - checkedControls,
    },
  }
}

/** Read the repository tree (including docs/config) and analyze it. */
export function runLegalAudit(root: string, options: LegalAuditOptions = {}): LegalResult {
  const tree = loadContractTree(root, { extraExtensions: LEGAL_EXTENSIONS })
  const filter = options.files ? new Set(options.files.map(normalizePath)) : undefined
  const files: LegalFile[] = tree.files
    .filter((file) => !filter || filter.has(file.path))
    .map((file) => ({ path: file.path, source: file.source }))
  return analyzeLegalFiles(files, options)
}
