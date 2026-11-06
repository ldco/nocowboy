/**
 * Tracked baseline for graph-backed audit findings.
 *
 * The graph rules (cycles, layer violations, dead exports, unreachable symbols)
 * find real legacy defects in an existing tree. Requiring the whole tree to be
 * clean on the first run would either block every commit or tempt the rules to
 * exclude whole source trees. Instead the reviewed baseline records the
 * legacy findings by stable id (`scripts/audit-baseline.json`); a run reports
 * only findings whose id is not in the baseline. The ratchet can therefore
 * only shrink: a new finding fails, a fixed one shows as a removable entry.
 *
 * The stable id (see `finding.ts`) excludes line numbers and evidence, so a
 * moved line does not look like a new finding and a baseline entry survives
 * refactors that do not change the defect.
 *
 * Pure except for `loadBaseline`/`writeBaseline`.
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { dedupeFindings, type AuditFinding } from "./finding"

/** Repository-relative path of the tracked baseline. */
export const AUDIT_BASELINE_PATH = "scripts/audit-baseline.json"
export const AUDIT_BASELINE_VERSION = 1

export interface AuditBaselineEntry {
  /** Stable finding id (`af_` + 32 hex). */
  id: string
  /** Rule that produced the finding, for reviewability. */
  ruleId: string
  /** Repository-relative path, for reviewability. */
  path: string
}

export interface AuditBaseline {
  version: number
  findings: AuditBaselineEntry[]
}

export interface BaselineComparison {
  /** Findings whose id is absent from the baseline. */
  newFindings: AuditFinding[]
  /** Findings already accepted by the baseline. */
  legacyFindings: AuditFinding[]
  /** Baseline ids that no longer occur (the ratchet can be lowered). */
  fixed: string[]
  /** True when the run introduced no new finding. */
  ok: boolean
}

export class AuditBaselineError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AuditBaselineError"
  }
}

const ID_PREFIX = "af_"

/** Build a baseline from a finding set; sorted by id for stable diffs. */
export function createBaseline(findings: readonly AuditFinding[]): AuditBaseline {
  const entries = dedupeFindings(findings).map((finding) => ({
    id: finding.id,
    ruleId: finding.ruleId,
    path: finding.path,
  }))
  entries.sort((a, b) => a.id.localeCompare(b.id))
  return { version: AUDIT_BASELINE_VERSION, findings: entries }
}

function isEntry(value: unknown): value is AuditBaselineEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const entry = value as Record<string, unknown>
  return (
    typeof entry.id === "string" &&
    entry.id.startsWith(ID_PREFIX) &&
    typeof entry.ruleId === "string" &&
    entry.ruleId.trim() !== "" &&
    typeof entry.path === "string" &&
    entry.path.trim() !== ""
  )
}

/**
 * Parse a baseline file. Trust-boundary validation: a malformed baseline fails
 * loudly instead of silently accepting every finding as legacy.
 */
export function parseBaseline(json: string): AuditBaseline {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new AuditBaselineError(`invalid audit baseline JSON: ${reason}`)
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new AuditBaselineError("audit baseline must be an object")
  }
  const record = data as Record<string, unknown>
  if (record.version !== AUDIT_BASELINE_VERSION) {
    throw new AuditBaselineError(
      `audit baseline version must be ${AUDIT_BASELINE_VERSION}, got ${String(record.version)}`,
    )
  }
  if (!Array.isArray(record.findings)) {
    throw new AuditBaselineError('audit baseline requires a "findings" array')
  }
  const findings = record.findings.map((entry, index) => {
    if (!isEntry(entry)) throw new AuditBaselineError(`invalid audit baseline entry at index ${index}`)
    return { id: entry.id, ruleId: entry.ruleId, path: entry.path }
  })
  return { version: AUDIT_BASELINE_VERSION, findings }
}

/** Read a baseline; a missing file is an empty baseline (every finding is new). */
export function loadBaseline(path: string): AuditBaseline {
  if (!existsSync(path)) return { version: AUDIT_BASELINE_VERSION, findings: [] }
  return parseBaseline(readFileSync(path, "utf-8"))
}

/** Write the current findings as the accepted baseline. */
export function writeBaseline(path: string, findings: readonly AuditFinding[]): AuditBaseline {
  const baseline = createBaseline(findings)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(baseline, null, 2) + "\n", "utf-8")
  return baseline
}

/** Report only findings a baseline does not already accept. */
export function compareFindings(findings: readonly AuditFinding[], baseline: AuditBaseline): BaselineComparison {
  const current = dedupeFindings(findings)
  const known = new Set(baseline.findings.map((entry) => entry.id))
  const newFindings = current.filter((finding) => !known.has(finding.id))
  const legacyFindings = current.filter((finding) => known.has(finding.id))
  const currentIds = new Set(current.map((finding) => finding.id))
  const fixed = baseline.findings
    .filter((entry) => !currentIds.has(entry.id))
    .map((entry) => entry.id)
    .sort()
  return {
    newFindings,
    legacyFindings,
    fixed,
    ok: newFindings.length === 0,
  }
}
