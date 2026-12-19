/**
 * Shrink report for the tracked audit baselines.
 *
 * The ratchet only says "the baseline did not grow". This report answers the
 * question the ratchet cannot: is the baseline actually getting smaller, where
 * is the mass, how old is the debt, and what is the next concrete reduction?
 *
 * It is printed by `audit project-audit` on every full run (the fixed ids are already
 * known from the ratchet comparison) and is also used by the baseline command
 * to summarize an update. The report never changes a file.
 */

import type { AuditBaseline, AuditBaselineEntry, AuditBaselineKind } from "./baseline"
import {
  evaluateReleaseBudget,
  resolveBaselineNote,
  type BaselineBudget,
  type BaselineNotes,
  type ReleaseBudgetResult,
} from "./baseline-notes"

interface ShrinkFixedEntry {
  id: string
  ruleId: string
  path: string
  /** Days since the entry was accepted; absent when no `introduced` note exists. */
  ageDays?: number
  owner?: string
  reason?: string
  expires?: string
}

interface ShrinkRuleRow {
  ruleId: string
  count: number
  /** Concrete next step for this rule (fix, allowlist or delete the rule). */
  action: string
  owner?: string
}

interface ShrinkAreaRow {
  area: string
  count: number
}

interface ShrinkAgeSummary {
  known: number
  unknown: number
  medianDays?: number
  oldest?: { id: string; ruleId: string; ageDays: number }
}

export interface ShrinkReport {
  kind: AuditBaselineKind
  release?: string
  /** True when every entry resolved owner/reason/expiry from the notes store. */
  annotated: boolean
  entries: number
  fixed: ShrinkFixedEntry[]
  topRules: ShrinkRuleRow[]
  topAreas: ShrinkAreaRow[]
  ages: ShrinkAgeSummary
  /** Accepted entries whose expiry date has passed. */
  expired: ShrinkFixedEntry[]
  budget?: ReleaseBudgetResult
}

interface ShrinkReportInput {
  kind: AuditBaselineKind
  baseline: AuditBaseline
  /** Ids the current scan no longer reports (from `compareFindings`). */
  fixedIds: readonly string[]
  notes?: BaselineNotes
  now?: Date
  /** Number of rules/areas in the tables; defaults to 5. */
  top?: number
  /** Release budget for this detector, usually `notes.budget`. */
  budget?: BaselineBudget
}

const RULE_ACTIONS: Record<string, string> = {
  "graph/dead-exports": "fix: remove the export or wire it into a real consumer",
  "graph/unreachable-symbols": "fix: delete the symbol or register the dynamic entry point",
  "graph/import-cycles": "fix: split the lowest edge of the cycle",
  "graph/layer-violations": "fix: move the module or invert the dependency",
  "boundary/unvalidated-input": "fix: validate at the trust boundary; allowlist only with an owner and expiry",
  "language/typescript/ts-suppress-type-checking": "fix: remove the suppression or narrow the type",
  "language/typescript/ts-hardcoded-secret": "fix: move the fixture literal to an allowlisted path; never accept a real secret",
  "language/typescript/ts-unsafe-html-sink": "fix: use the sanitizer API or prove the sink is trusted",
  "language/typescript/ts-dynamic-eval": "fix: replace eval with an explicit dispatcher",
  "language/typescript/ts-throw-literal": "fix: throw an Error subclass",
  "language/typescript/ts-async-foreach": "fix: use for-of when ordering matters; otherwise annotate the intent",
}

function actionFor(ruleId: string): string {
  return RULE_ACTIONS[ruleId] ?? "fix the finding; an accepted allowlist entry needs an owner, reason and expiry"
}

const DAY_MS = 24 * 60 * 60 * 1000

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function ageDays(introduced: string | undefined, now: Date): number | undefined {
  if (!introduced) return undefined
  const start = Date.parse(`${introduced}T00:00:00Z`)
  if (Number.isNaN(start)) return undefined
  const days = Math.floor((now.getTime() - start) / DAY_MS)
  return days < 0 ? 0 : days
}

/** Package/area key used by the "top packages" table. */
function areaOf(path: string): string {
  const segments = path.split("/")
  if (segments.length >= 2 && (segments[0] === "packages" || segments[0] === "packaging")) {
    return `${segments[0]}/${segments[1]}`
  }
  return segments[0] ?? path
}

function collectFixed(
  baseline: AuditBaseline,
  fixedIds: readonly string[],
  notes: BaselineNotes | undefined,
  now: Date,
): ShrinkFixedEntry[] {
  const byId = new Map<string, AuditBaselineEntry>(baseline.findings.map((entry) => [entry.id, entry]))
  const result: ShrinkFixedEntry[] = []
  for (const id of fixedIds) {
    const entry = byId.get(id)
    if (!entry) continue
    const note = notes ? resolveBaselineNote(entry, notes) : {}
    const days = ageDays(note.introduced, now)
    result.push({
      id: entry.id,
      ruleId: entry.ruleId,
      path: entry.path,
      ...(days !== undefined ? { ageDays: days } : {}),
      ...(note.owner ? { owner: note.owner } : {}),
      ...(note.reason ? { reason: note.reason } : {}),
      ...(note.expires ? { expires: note.expires } : {}),
    })
  }
  return result.sort((left, right) => left.id.localeCompare(right.id))
}

function topRules(
  baseline: AuditBaseline,
  notes: BaselineNotes | undefined,
  top: number,
): ShrinkRuleRow[] {
  const counts = new Map<string, number>()
  for (const entry of baseline.findings) counts.set(entry.ruleId, (counts.get(entry.ruleId) ?? 0) + 1)
  return [...counts.entries()]
    .map(([ruleId, count]) => {
      const owner = notes?.rules[ruleId]?.owner ?? notes?.defaults?.owner
      return { ruleId, count, action: actionFor(ruleId), ...(owner ? { owner } : {}) }
    })
    .sort((left, right) => right.count - left.count || left.ruleId.localeCompare(right.ruleId))
    .slice(0, top)
}

function topAreas(baseline: AuditBaseline, top: number): ShrinkAreaRow[] {
  const counts = new Map<string, number>()
  for (const entry of baseline.findings) {
    const area = areaOf(entry.path)
    counts.set(area, (counts.get(area) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([area, count]) => ({ area, count }))
    .sort((left, right) => right.count - left.count || left.area.localeCompare(right.area))
    .slice(0, top)
}

function expiredEntry(
  entry: AuditBaselineEntry,
  note: { owner?: string; reason?: string },
  days: number | undefined,
  expires: string,
): ShrinkFixedEntry {
  return {
    id: entry.id,
    ruleId: entry.ruleId,
    path: entry.path,
    ...(days !== undefined ? { ageDays: days } : {}),
    ...(note.owner ? { owner: note.owner } : {}),
    ...(note.reason ? { reason: note.reason } : {}),
    expires,
  }
}

function summarizeAges(
  baseline: AuditBaseline,
  notes: BaselineNotes | undefined,
  now: Date,
): { ages: ShrinkAgeSummary; expired: ShrinkFixedEntry[] } {
  const known: number[] = []
  let unknown = 0
  let oldest: ShrinkAgeSummary["oldest"]
  const today = isoDay(now)
  const expired: ShrinkFixedEntry[] = []
  for (const entry of baseline.findings) {
    const note = notes ? resolveBaselineNote(entry, notes) : {}
    const days = ageDays(note.introduced, now)
    if (days === undefined) {
      unknown += 1
    } else {
      known.push(days)
      if (!oldest || days > oldest.ageDays) oldest = { id: entry.id, ruleId: entry.ruleId, ageDays: days }
    }
    if (note.expires && note.expires < today) {
      expired.push(expiredEntry(entry, note, days, note.expires))
    }
  }
  known.sort((left, right) => left - right)
  const middle = Math.floor(known.length / 2)
  const medianDays =
    known.length === 0
      ? undefined
      : known.length % 2 === 1
        ? known[middle]
        : Math.floor((known[middle - 1] + known[middle]) / 2)
  return {
    ages: {
      known: known.length,
      unknown,
      ...(medianDays !== undefined ? { medianDays } : {}),
      ...(oldest ? { oldest } : {}),
    },
    expired: expired.sort((left, right) => left.id.localeCompare(right.id)),
  }
}

/**
 * Build the shrink report. `fixedIds` come from the ratchet comparison, so the
 * report and the gate always describe the same scan.
 */
export function buildShrinkReport(input: ShrinkReportInput): ShrinkReport {
  const now = input.now ?? new Date()
  const top = input.top ?? 5
  const notes = input.notes
  const fixed = collectFixed(input.baseline, input.fixedIds, notes, now)
  const { ages, expired } = summarizeAges(input.baseline, notes, now)
  const annotated =
    input.baseline.findings.length === 0 ||
    (notes !== undefined &&
      input.baseline.findings.every((entry) => {
        const note = resolveBaselineNote(entry, notes)
        return note.owner !== undefined && note.reason !== undefined && note.expires !== undefined
      }))
  const budget =
    input.budget && input.budget.detectors[input.kind]
      ? evaluateReleaseBudget(input.budget, { [input.kind]: input.baseline.findings.length }, [input.kind])[0]
      : undefined
  return {
    kind: input.kind,
    ...(input.budget ? { release: input.budget.release } : {}),
    annotated,
    entries: input.baseline.findings.length,
    fixed,
    topRules: topRules(input.baseline, notes, top),
    topAreas: topAreas(input.baseline, top),
    ages,
    expired,
    ...(budget ? { budget } : {}),
  }
}

export { renderShrinkReport } from "./shrink-render"
