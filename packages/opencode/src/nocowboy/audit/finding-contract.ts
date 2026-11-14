/**
 * The finding contract: identity fields, severity lanes and the shape every
 * detector writes to. Kept apart from `finding.ts` so the contract stays small
 * enough to read and the identity rules stay in one module.
 */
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
export const AUDIT_FINDING_OPTIONAL_FIELDS = ["requirementId", "value"] as const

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
  /**
   * Measured magnitude (lines for size rules, decision points for complexity).
   * Never part of the stable id: the id names the defect, the value says how
   * big it is today, so a file that grew is a regression under the no-grow
   * baseline even though its identity did not change.
   */
  value?: number
}

/** `req.<source>.<slug>` — the stable id form the requirements extractor emits. */
export const ID_PREFIX = "af_"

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

/**
 * Whether a finding belongs in the accepted-debt baseline.
 *
 * A baseline entry is an accepted defect. A coverage observation is not: an
 * info/hypothesis finding reports what a rule could not examine, and baselining
 * it would turn the ratchet own policy into permanent debt.
 */
export function isBaselineFinding(finding: AuditFinding): boolean {
  return !(finding.confidence === "hypothesis" && finding.severity === "info")
}
