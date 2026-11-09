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

export const FINDING_SEVERITIES = ["info", "warning", "error", "critical"] as const
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number]

export const FINDING_CONFIDENCES = ["confirmed", "hypothesis"] as const
export type FindingConfidence = (typeof FINDING_CONFIDENCES)[number]

export const FINDING_DETECTORS = ["deterministic", "semantic", "hybrid"] as const
export type FindingDetector = (typeof FINDING_DETECTORS)[number]

/** The finding contract fields, in stable order. */
export const AUDIT_FINDING_FIELDS = [
  "id",
  "language",
  "ruleId",
  "ruleVersion",
  "severity",
  "confidence",
  "detector",
  "path",
  "line",
  "evidence",
  "repro",
  "message",
] as const

/**
 * Optional contract fields. A finding may omit them; when present they are
 * validated by the same schema and the runtime guard.
 *
 * `requirementId` links a finding to the requirement it violates
 * (`req.csrf.all-mutations`). The audit layer requires it for agent findings
 * whose zone declares applicable requirements; deterministic rules may omit it.
 */
export const AUDIT_FINDING_OPTIONAL_FIELDS = ["requirementId"] as const

/** The contract. Exactly these fields; no per-detector extras. */
export interface AuditFinding {
  /** Stable id: `language + ruleId + path + symbol`. Survives restarts and line shifts. */
  id: string
  /** Language of the audited file, or `"unknown"` when no rule covers it. */
  language: string
  /** Rule id as registered in the `(language, ruleId)` registry. */
  ruleId: string
  /** Semver of the rule that produced this finding. */
  ruleVersion: string
  severity: FindingSeverity
  /** `confirmed` = proven; `hypothesis` = inferred and needs evidence. */
  confidence: FindingConfidence
  detector: FindingDetector
  /** Repository-relative path, forward slashes. */
  path: string
  /** 1-based line; always >= 1. */
  line: number
  /** Proof attached to the finding. Merged on dedup, never duplicated. */
  evidence: string[]
  /** How to reproduce the finding, e.g. a command or the steps taken. */
  repro: string
  /** Human-readable statement of the defect. */
  message: string
  /** Requirement this finding violates; `req.*`, from the requirements context. */
  requirementId?: string
}

/** `req.<source>.<slug>` — the stable id form the requirements extractor emits. */
export const REQUIREMENT_ID_PATTERN = /^req\.[a-z0-9][a-z0-9._-]*$/

/**
 * What a detector supplies. `symbol` participates in the stable id (function,
 * class, rule target), so two findings of the same rule on different symbols
 * stay distinct, while re-running the detector on the same symbol produces the
 * same id even after the line moved. A missing symbol means file-level scope.
 */
export type FindingInput = Omit<AuditFinding, "id"> & { symbol?: string }

export class AuditFindingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AuditFindingError"
  }
}

const ID_PREFIX = "af_"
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

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string" && item.trim() !== "")
}

/**
 * Runtime guard for findings entering from outside the process (CLI input
 * files, cached results). Trust-boundary validation: a malformed finding must
 * fail loudly instead of producing an invalid report.
 */
export function isAuditFinding(value: unknown): value is AuditFinding {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const finding = value as Record<string, unknown>
  const allowed = new Set([
    "id",
    "language",
    "ruleId",
    "ruleVersion",
    "severity",
    "confidence",
    "detector",
    "path",
    "line",
    "evidence",
    "repro",
    "message",
    "requirementId",
  ])
  for (const key of Object.keys(finding)) if (!allowed.has(key)) return false
  if (
    finding.requirementId !== undefined &&
    (typeof finding.requirementId !== "string" || !REQUIREMENT_ID_PATTERN.test(finding.requirementId))
  ) {
    return false
  }
  return (
    typeof finding.id === "string" &&
    finding.id.startsWith(ID_PREFIX) &&
    typeof finding.language === "string" &&
    finding.language.trim() !== "" &&
    typeof finding.ruleId === "string" &&
    finding.ruleId.trim() !== "" &&
    typeof finding.ruleVersion === "string" &&
    typeof finding.severity === "string" &&
    (FINDING_SEVERITIES as readonly string[]).includes(finding.severity) &&
    typeof finding.confidence === "string" &&
    (FINDING_CONFIDENCES as readonly string[]).includes(finding.confidence) &&
    typeof finding.detector === "string" &&
    (FINDING_DETECTORS as readonly string[]).includes(finding.detector) &&
    typeof finding.path === "string" &&
    finding.path.trim() !== "" &&
    typeof finding.line === "number" &&
    Number.isInteger(finding.line) &&
    finding.line >= 1 &&
    isStringArray(finding.evidence) &&
    typeof finding.repro === "string" &&
    typeof finding.message === "string" &&
    finding.message.trim() !== ""
  )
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

/**
 * JSON Schema (draft-07) for `AuditFinding`. Published so detectors and
 * downstream consumers validate against the same contract the code enforces.
 */
export const FINDING_JSON_SCHEMA = {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: "https://nocowboy.dev/schemas/audit-finding.json",
  title: "AuditFinding",
  type: "object",
  additionalProperties: false,
  required: [...AUDIT_FINDING_FIELDS],
  properties: {
    id: { type: "string", pattern: "^af_[0-9a-f]{32}$" },
    language: { type: "string", minLength: 1 },
    ruleId: { type: "string", minLength: 1 },
    ruleVersion: {
      type: "string",
      pattern: "^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?$",
    },
    severity: { type: "string", enum: [...FINDING_SEVERITIES] },
    confidence: { type: "string", enum: [...FINDING_CONFIDENCES] },
    detector: { type: "string", enum: [...FINDING_DETECTORS] },
    path: { type: "string", minLength: 1 },
    line: { type: "integer", minimum: 1 },
    evidence: {
      type: "array",
      minItems: 1,
      items: { type: "string", minLength: 1 },
    },
    repro: { type: "string" },
    message: { type: "string", minLength: 1 },
    requirementId: { type: "string", pattern: "^req\\.[a-z0-9][a-z0-9._-]*$" },
  },
} as const
