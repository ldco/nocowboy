/**
 * The unified audit finding.
 *
 * Every detector in the harness — quality-ratchet counters, TypeScript
 * diagnostics, roadmap audits, review findings — used to produce its own
 * incompatible shape. This module is the one contract they all write to, so
 * findings can be stored, deduplicated across runs, prioritized and fed back
 * into the roadmap.
 *
 * Language independence is part of the contract: the harness audits any
 * language, so `language` is a required field and participates in the stable
 * id. An unknown language is never dropped — it is preserved as `"unknown"`
 * and recorded in coverage by `registry.ts`.
 *
 * Pure: no filesystem, no engine.
 */

import { createHash } from "node:crypto"
import {
  AuditFindingError,
  ID_PREFIX,
  REQUIREMENT_ID_PATTERN,
  type AuditFinding,
  type FindingInput,
  type FindingSeverity,
} from "./finding-contract"

export * from "./finding-contract"
export { FINDING_JSON_SCHEMA } from "./finding-schema"
export { isAuditFinding, parseFindings, parseFindingsValue } from "./finding-validate"


const ID_HEX_LENGTH = 32

export interface FindingIdentity {
  language: string
  ruleId: string
  path: string
  symbol?: string
}

function normalizeLanguage(value: string): string {
  return value.trim().toLowerCase() || "unknown"
}

function normalizePath(value: string): string {
  return value.trim().replace(/\\/g, "/").replace(/^\.\//, "")
}

/**
 * Stable id = SHA-256 of `[language, ruleId, path, symbol]`.
 *
 * JSON encoding is used instead of string concatenation so a separator inside
 * one component cannot collide with another component (no `a|b` vs `a` + `|b`).
 * `line` and `evidence` are deliberately excluded: a moved line or a richer
 * evidence string must not create a second identity for the same defect.
 */
export function stableFindingId(identity: FindingIdentity): string {
  const payload = JSON.stringify([
    normalizeLanguage(identity.language),
    identity.ruleId.trim(),
    normalizePath(identity.path),
    (identity.symbol ?? "").trim(),
  ])
  return ID_PREFIX + createHash("sha256").update(payload).digest("hex").slice(0, ID_HEX_LENGTH)
}

function uniqueEvidence(evidence: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of evidence) {
    const value = item.trim()
    if (!value || seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

function normalizeLine(line: number): number {
  return Number.isInteger(line) && line >= 1 ? line : 1
}

/** Build a contract-valid finding and compute its stable id. */
export function createFinding(input: FindingInput): AuditFinding {
  const language = normalizeLanguage(input.language)
  const ruleId = input.ruleId.trim()
  const path = input.path.trim()
  const message = input.message.trim()
  const evidence = uniqueEvidence(input.evidence)
  if (!ruleId) throw new AuditFindingError("audit finding requires a non-empty ruleId")
  if (!path) throw new AuditFindingError("audit finding requires a non-empty path")
  if (!message) throw new AuditFindingError("audit finding requires a non-empty message")
  if (evidence.length === 0) throw new AuditFindingError("audit finding requires at least one evidence item")
  const value = input.value
  if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
    throw new AuditFindingError(`audit finding value must be a non-negative integer, got ${JSON.stringify(value)}`)
  }
  const requirementId = input.requirementId?.trim()
  if (requirementId !== undefined && !REQUIREMENT_ID_PATTERN.test(requirementId)) {
    throw new AuditFindingError(`audit finding requirementId must match ${REQUIREMENT_ID_PATTERN}, got ${JSON.stringify(input.requirementId)}`)
  }
  return {
    id: stableFindingId({ language, ruleId, path, symbol: input.symbol }),
    language,
    ruleId,
    ruleVersion: input.ruleVersion,
    severity: input.severity,
    confidence: input.confidence,
    detector: input.detector,
    path,
    line: normalizeLine(input.line),
    evidence,
    repro: input.repro,
    message,
    ...(requirementId ? { requirementId } : {}),
    ...(value !== undefined ? { value } : {}),
  }
}

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  info: 0,
  warning: 1,
  error: 2,
  critical: 3,
}

export function severityRank(severity: FindingSeverity): number {
  return SEVERITY_RANK[severity]
}

function mergeMessage(left: string, right: string): string {
  const messages = uniqueEvidence([left, right])
  return messages.join(" | ")
}

/** Merge duplicate findings, strengthening the verdict and unioning evidence. */
function mergeFindings(left: AuditFinding, right: AuditFinding): AuditFinding {
  return {
    ...left,
    severity: severityRank(left.severity) >= severityRank(right.severity) ? left.severity : right.severity,
    confidence: left.confidence === "confirmed" || right.confidence === "confirmed" ? "confirmed" : "hypothesis",
    detector: left.detector === right.detector ? left.detector : "hybrid",
    line: Math.min(left.line, right.line),
    evidence: uniqueEvidence([...left.evidence, ...right.evidence]),
    repro: left.repro.trim() ? left.repro : right.repro,
    message: mergeMessage(left.message, right.message),
    ...(left.requirementId ?? right.requirementId
      ? { requirementId: left.requirementId ?? right.requirementId }
      : {}),
    ...(left.value !== undefined || right.value !== undefined
      ? { value: Math.max(left.value ?? 0, right.value ?? 0) }
      : {}),
  }
}

/**
 * Collapse findings that share a stable id.
 *
 * The id already encodes `(language, ruleId, path, symbol)`, so dedup is
 * grouping by id: one rule on one symbol yields exactly one finding whose
 * evidence is the union of every observation. Order is first-seen.
 */
export function dedupeFindings(findings: readonly AuditFinding[]): AuditFinding[] {
  const byId = new Map<string, AuditFinding>()
  for (const finding of findings) {
    const existing = byId.get(finding.id)
    byId.set(finding.id, existing ? mergeFindings(existing, finding) : finding)
  }
  return [...byId.values()]
}

