/**
 * Trust-boundary validation for semantic findings.
 *
 * A semantic claim arrives as untrusted JSON produced by a model. Before it
 * becomes an `AuditFinding` it must prove it is actionable: a claim, an
 * evidence array, a repository path with a 1-based line, and a repro. A claim
 * without any of those is dropped, because the report only accepts findings a
 * human can locate and reproduce.
 *
 * The validator never promotes confidence. Semantic output is a hypothesis by
 * definition; the adversarial verifier is the only component that can confirm
 * it.
 */

import { createHash } from "node:crypto"
import {
  FINDING_CONFIDENCES,
  FINDING_SEVERITIES,
  createFinding,
  type AuditFinding,
  type FindingConfidence,
  type FindingSeverity,
} from "../finding"

export const SEMANTIC_RULE_VERSION = "1.0.0"

/** `ruleId` namespace for semantic claims in one language. */
export function semanticRuleId(language: string): string {
  return `semantic/${language.trim().toLowerCase() || "unknown"}`
}

/** A validated semantic claim, ready to become a finding. */
export interface SemanticClaim {
  claim: string
  file: string
  line: number
  evidence: string[]
  repro: string
  confidence: FindingConfidence
  symbol?: string
  severity?: FindingSeverity
}

export type SemanticValidationResult =
  | { ok: true; claim: SemanticClaim }
  | { ok: false; problems: string[] }

export interface ValidateSemanticClaimOptions {
  /** Zone files. When supplied, a claim outside the zone is rejected. */
  files?: readonly string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function toPosix(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "")
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}

function parseConfidence(value: unknown): FindingConfidence | undefined {
  if (typeof value !== "string" || !(FINDING_CONFIDENCES as readonly string[]).includes(value)) return undefined
  return value as FindingConfidence
}

function parseSeverity(value: unknown): FindingSeverity | undefined {
  if (typeof value !== "string" || !(FINDING_SEVERITIES as readonly string[]).includes(value)) return undefined
  return value as FindingSeverity
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  const out: string[] = []
  for (const item of value) {
    const text = nonEmptyString(item)
    if (!text) return undefined
    out.push(text)
  }
  return out
}

/**
 * Validate one untrusted semantic claim. Problems are collected, not thrown, so
 * the runner can report every rejection with a reason instead of dropping the
 * whole batch on the first malformed item.
 */
export function validateSemanticClaim(
  value: unknown,
  options: ValidateSemanticClaimOptions = {},
): SemanticValidationResult {
  const problems: string[] = []
  if (!isRecord(value)) return { ok: false, problems: ["claim must be an object"] }

  const claim = nonEmptyString(value.claim)
  if (!claim) problems.push("claim is missing")

  const file = nonEmptyString(value.file)
  if (!file) problems.push("file is missing (a finding needs file:line)")
  else if (options.files) {
    const zone = new Set(options.files.map((entry) => toPosix(entry)))
    if (!zone.has(toPosix(file))) problems.push(`file ${file} is outside the audited subsystem`)
  }

  const line =
    typeof value.line === "number" && Number.isInteger(value.line) && value.line >= 1 ? value.line : undefined
  if (line === undefined) problems.push("line is missing or invalid (a finding needs file:line, 1-based)")

  const evidence = stringArray(value.evidence)
  if (!evidence) problems.push("evidence is missing or empty")

  const repro = nonEmptyString(value.repro)
  if (!repro) problems.push("repro is missing")

  const confidence = parseConfidence(value.confidence)
  if (!confidence) problems.push(`confidence must be one of ${FINDING_CONFIDENCES.join(", ")}`)
  else if (confidence !== "hypothesis") {
    problems.push('confidence must be "hypothesis"; a semantic claim is unverified until the adversarial verifier confirms it')
  }

  const severity = parseSeverity(value.severity)
  if (value.severity !== undefined && !severity) {
    problems.push(`severity must be one of ${FINDING_SEVERITIES.join(", ")}`)
  }

  const symbol = nonEmptyString(value.symbol)
  if (value.symbol !== undefined && !symbol) problems.push("symbol must be a non-empty string when present")

  // Required fields are reported above; this guard lets TypeScript narrow them
  // without a non-null assertion. A later guard still returns optional-field
  // problems (severity, symbol) when the required fields are present.
  if (!claim || !file || line === undefined || !evidence || !repro || !confidence) {
    return { ok: false, problems }
  }
  if (problems.length > 0) return { ok: false, problems }

  return {
    ok: true,
    claim: {
      claim,
      file: toPosix(file),
      line,
      evidence,
      repro,
      confidence,
      ...(symbol ? { symbol } : {}),
      ...(severity ? { severity } : {}),
    },
  }
}

function claimSymbol(claim: string): string {
  return `claim:${createHash("sha256").update(claim).digest("hex").slice(0, 12)}`
}

/**
 * Convert a validated claim into the unified finding. `detector` is
 * `"semantic"` and `confidence` is forced to `"hypothesis"`: only the
 * adversarial verifier may confirm a semantic finding.
 */
export function toSemanticFinding(claim: SemanticClaim, language: string): AuditFinding {
  const normalized = language.trim().toLowerCase() || "unknown"
  return createFinding({
    language: normalized,
    ruleId: semanticRuleId(normalized),
    ruleVersion: SEMANTIC_RULE_VERSION,
    severity: claim.severity ?? "warning",
    confidence: "hypothesis",
    detector: "semantic",
    path: claim.file,
    line: claim.line,
    evidence: claim.evidence,
    repro: claim.repro,
    message: claim.claim,
    symbol: claim.symbol ?? claimSymbol(claim.claim),
  })
}
