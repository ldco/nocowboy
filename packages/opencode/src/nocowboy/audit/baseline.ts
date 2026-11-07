/**
 * Tracked baseline for graph-backed audit findings.
 *
 * The graph and structure rules (cycles, layer violations, dead exports,
 * unreachable symbols; file size, function size, complexity) find real legacy
 * defects in an existing tree. Requiring the whole tree to be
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

/** Repository-relative path of the tracked graph baseline. */
export const AUDIT_BASELINE_PATH = "scripts/audit-baseline.json"

/**
 * Every tracked audit baseline, by detector family. One command manages all of
 * them so a release cannot regenerate one family in the trunk and another in a
 * linked worktree.
 */
export const AUDIT_BASELINES = {
  graph: AUDIT_BASELINE_PATH,
  workflow: "scripts/audit-workflow-baseline.json",
  boundary: "scripts/audit-boundary-baseline.json",
  structure: "scripts/audit-structure-baseline.json",
  assets: "scripts/audit-assets-baseline.json",
} as const

export type AuditBaselineKind = keyof typeof AUDIT_BASELINES

/** Every detector family, in the order the baseline command processes them. */
export const AUDIT_BASELINE_KINDS = ["graph", "workflow", "boundary", "structure", "assets"] as const satisfies readonly AuditBaselineKind[]

/** Trust-boundary guard for a kind read from CLI flags, notes or JSON. */
export function isAuditBaselineKind(value: string): value is AuditBaselineKind {
  return (AUDIT_BASELINE_KINDS as readonly string[]).includes(value)
}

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

interface BaselineCompareOptions {
  /**
   * Whether a baseline path is present in the scanned tree. When supplied, a
   * missing id whose file is absent is reported as `unseen` instead of
   * `fixed`: a linked worktree lacking ignored sources must not look like it
   * fixed them.
   */
  present?: (path: string) => boolean
  /**
   * The files this run actually examined. When supplied, a baseline entry whose
   * path is outside the run's scope is `outOfScope`, never `fixed`: a diff run
   * sees only the changed files and their graph zone, so comparing it against
   * the whole baseline would claim every untouched defect was repaired.
   */
  inScope?: (path: string) => boolean
}

export interface BaselineComparison {
  /** Findings whose id is absent from the baseline. */
  newFindings: AuditFinding[]
  /** Findings already accepted by the baseline. */
  legacyFindings: AuditFinding[]
  /** Baseline ids that no longer occur and whose file is present (or unknown). */
  fixed: string[]
  /** Baseline ids absent only because their file is absent from the scanned tree. */
  unseen: string[]
  /** Baseline ids the run did not examine (diff scope); neither fixed nor new. */
  outOfScope: string[]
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

/**
 * Whether a finding belongs in the accepted-debt baseline.
 *
 * A baseline entry is an accepted defect. An `info`/`hypothesis` finding is a
 * coverage observation, not a defect: the graph audit reports the namespace
 * self re-export convention this way. Baselining a convention would make the
 * ratchet treat its own policy as permanent debt and hide the real signal, so
 * coverage findings are reported in their own section and never compared
 * against (or merged into) the baseline. A confirmed self-import remains a
 * defect and stays baselined.
 */
function isBaselineFinding(finding: AuditFinding): boolean {
  return !(finding.confidence === "hypothesis" && finding.severity === "info")
}

/** Build a baseline from a finding set; sorted by id for stable diffs. */
export function createBaseline(findings: readonly AuditFinding[]): AuditBaseline {
  const entries = dedupeFindings(findings.filter(isBaselineFinding)).map((finding) => ({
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

/** Write an already-built baseline, normalizing order and version. */
export function saveBaseline(path: string, baseline: AuditBaseline): AuditBaseline {
  const entries = [...baseline.findings].sort((a, b) => a.id.localeCompare(b.id))
  const normalized: AuditBaseline = { version: AUDIT_BASELINE_VERSION, findings: entries }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(normalized, null, 2) + "\n", "utf-8")
  return normalized
}

/** Write the current findings as the accepted baseline. */
export function writeBaseline(path: string, findings: readonly AuditFinding[]): AuditBaseline {
  return saveBaseline(path, createBaseline(findings))
}

interface BaselineMergeResult {
  baseline: AuditBaseline
  /** Entries added because the scan reports them and the baseline did not. */
  added: AuditBaselineEntry[]
  /** Entries kept although the scan does not report them (union semantics). */
  preserved: AuditBaselineEntry[]
}

/**
 * Union merge: add every scanned finding and keep every existing entry.
 *
 * This is the default `--update` semantics. A scan of a tree that lacks ignored
 * sources (a linked worktree, a partial checkout) must never shrink the
 * baseline: removal is a separate, explicit `--prune` operation.
 */
export function mergeBaseline(
  findings: readonly AuditFinding[],
  baseline: AuditBaseline,
): BaselineMergeResult {
  const current = createBaseline(findings).findings
  const currentIds = new Set(current.map((entry) => entry.id))
  const baselineIds = new Set<string>()
  for (const entry of baseline.findings) {
    if (baselineIds.has(entry.id)) {
      throw new AuditBaselineError(`audit baseline contains a duplicate finding id: ${entry.id}`)
    }
    baselineIds.add(entry.id)
  }
  const added = current.filter((entry) => !baselineIds.has(entry.id))
  const preserved = baseline.findings.filter((entry) => !currentIds.has(entry.id))
  const entries = [...current, ...preserved].sort((a, b) => a.id.localeCompare(b.id))
  return {
    baseline: { version: AUDIT_BASELINE_VERSION, findings: entries },
    added,
    preserved,
  }
}

interface BaselinePruneOptions {
  /**
   * Explicit ids to remove. Omitted means "remove every stale entry whose file
   * is still present"; an entry whose file is absent from the scanned tree
   * (`unseen`) is never removed implicitly.
   */
  ids?: readonly string[]
  /** Ids still reported by the current scan; required when `ids` is omitted. */
  currentIds?: ReadonlySet<string>
  /** Whether a path is present in the scanned tree. */
  present?: (path: string) => boolean
}

interface BaselinePruneResult {
  baseline: AuditBaseline
  removed: AuditBaselineEntry[]
}

/**
 * Remove baseline entries deliberately. With `ids` only the named entries are
 * removed and a live id is rejected; without `ids` every `fixed` entry (absent
 * id, present file) is removed while `unseen` entries (absent file) survive
 * the prune — that is what makes pruning in a partial tree non-destructive.
 */
export function pruneBaseline(baseline: AuditBaseline, options: BaselinePruneOptions = {}): BaselinePruneResult {
  const byId = new Map<string, AuditBaselineEntry>()
  for (const entry of baseline.findings) {
    if (byId.has(entry.id)) {
      throw new AuditBaselineError(`audit baseline contains a duplicate finding id: ${entry.id}`)
    }
    byId.set(entry.id, entry)
  }
  const removed: AuditBaselineEntry[] = []
  const explicit = options.ids && options.ids.length > 0 ? [...new Set(options.ids)] : undefined
  if (explicit) {
    for (const id of explicit) {
      const entry = byId.get(id)
      if (!entry) throw new AuditBaselineError(`cannot prune ${id}: not in the baseline`)
      if (options.currentIds?.has(id)) {
        throw new AuditBaselineError(`refusing to prune ${id}: the scan still reports it`)
      }
      byId.delete(id)
      removed.push(entry)
    }
  } else {
    if (!options.currentIds) {
      throw new AuditBaselineError("prune requires current findings; refusing to remove every entry")
    }
    for (const entry of baseline.findings) {
      if (options.currentIds.has(entry.id)) continue
      if (options.present && !options.present(entry.path)) continue
      byId.delete(entry.id)
      removed.push(entry)
    }
  }
  const entries = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
  removed.sort((a, b) => a.id.localeCompare(b.id))
  return { baseline: { version: AUDIT_BASELINE_VERSION, findings: entries }, removed }
}

/** Report only findings a baseline does not already accept. */
export function compareFindings(
  findings: readonly AuditFinding[],
  baseline: AuditBaseline,
  options: BaselineCompareOptions = {},
): BaselineComparison {
  // Coverage findings are report-only; comparing them with the defect baseline
  // would report the policy itself as new work on every run.
  const current = dedupeFindings(findings.filter(isBaselineFinding))
  const known = new Set(baseline.findings.map((entry) => entry.id))
  const newFindings = current.filter((finding) => !known.has(finding.id))
  const legacyFindings = current.filter((finding) => known.has(finding.id))
  const currentIds = new Set(current.map((finding) => finding.id))
  const fixed: string[] = []
  const unseen: string[] = []
  const outOfScope: string[] = []
  for (const entry of baseline.findings) {
    if (currentIds.has(entry.id)) continue
    if (options.inScope && !options.inScope(entry.path)) outOfScope.push(entry.id)
    else if (options.present && !options.present(entry.path)) unseen.push(entry.id)
    else fixed.push(entry.id)
  }
  fixed.sort()
  unseen.sort()
  outOfScope.sort()
  return {
    newFindings,
    legacyFindings,
    fixed,
    unseen,
    outOfScope,
    ok: newFindings.length === 0,
  }
}
