/**
 * Durable release quality trend.
 *
 * The gate compares a run against the stored record, not against a number
 * somebody typed. The artifact is `scripts/audit-quality-baseline.json`: a
 * stable, tracked, append-only list of records with no timestamps, so two runs
 * on the same tree produce the same bytes and CI re-runs do not grow the file.
 *
 * A record carries the targets it was measured under, the overall metrics and
 * one row per measured scope. Every row is either covered (with counts and
 * metrics) or unchecked (zero counts, null metrics) — never a row that claims a
 * metric it could not derive. Parsing is strict at the trust boundary: a
 * malformed file is rejected, not partially read and silently trusted.
 *
 * A duplicate record id is idempotent: the file keeps the earlier copy.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createHash } from "node:crypto"
import type { QualityTargets } from "./core"

export const DEFAULT_QUALITY_BASELINE_PATH = join("scripts", "audit-quality-baseline.json")
const BASELINE_VERSION = 1

export type BaselineScopeKind = "overall" | "domain" | "stack" | "profile"

export interface QualityBaselineScope {
  kind: BaselineScopeKind
  target: string
  cases: number
  cleanCases: number
  defectCases: number
  precision: number | null
  recall: number | null
  fpsr: number | null
}

export interface QualityBaselineRecord {
  /** SHA-256 of the compared payload. Same measurement, same id. */
  id: string
  targets: QualityTargets
  overall: QualityBaselineScope
  /** One row per measured scope, sorted by kind then target. */
  scopes: QualityBaselineScope[]
  /** Gap labels at record time; a new gap is a coverage regression. */
  gaps: string[]
}

/** Which compared value regressed. Precision/recall come from FPSR/DER. */
export type QualityRegressionMetric = "precision" | "recall" | "fpsr"

export interface QualityRegression {
  kind: BaselineScopeKind
  target: string
  metric: QualityRegressionMetric
  current: number | null
  baseline: number | null
}

export interface QualityBaselineComparison {
  previousId: string | null
  currentId: string
  regressions: QualityRegression[]
  /** A scope that was covered before and is now a gap (or vanished). */
  coverageRegressions: string[]
  /** Scopes measured for the first time; not regressions. */
  newScopes: string[]
}

export class QualityBaselineError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "QualityBaselineError"
  }
}

const RECORD_FIELDS = new Set(["id", "targets", "overall", "scopes", "gaps"])
const SCOPE_FIELDS = new Set([
  "kind",
  "target",
  "cases",
  "cleanCases",
  "defectCases",
  "precision",
  "recall",
  "fpsr",
])
const TARGET_FIELDS = new Set(["precision", "recall", "fpsr"])
const KINDS: ReadonlySet<string> = new Set(["overall", "domain", "stack", "profile"])
const TREND_EPSILON = 1e-9

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function nonNegativeInteger(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new QualityBaselineError(`${where} must be a non-negative integer`)
  }
  return value
}

function ratioOrNull(value: unknown, where: string): number | null {
  if (value === null) return null
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new QualityBaselineError(`${where} must be a number between 0 and 1 or null`)
  }
  return value
}

function parseTargets(value: unknown): QualityTargets {
  if (!isRecord(value)) throw new QualityBaselineError("quality baseline targets must be an object")
  for (const key of Object.keys(value)) {
    if (!TARGET_FIELDS.has(key)) throw new QualityBaselineError(`quality baseline targets has an unknown field: ${key}`)
  }
  const read = (key: keyof QualityTargets): number => {
    const raw = value[key]
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 1) {
      throw new QualityBaselineError(`quality baseline target ${key} must be a number between 0 and 1`)
    }
    return raw
  }
  return { precision: read("precision"), recall: read("recall"), fpsr: read("fpsr") }
}

function parseScope(value: unknown, where: string): QualityBaselineScope {
  if (!isRecord(value)) throw new QualityBaselineError(`${where} must be an object`)
  for (const key of Object.keys(value)) {
    if (!SCOPE_FIELDS.has(key)) throw new QualityBaselineError(`${where} has an unknown field: ${key}`)
  }
  const kind = value.kind
  if (typeof kind !== "string" || !KINDS.has(kind)) throw new QualityBaselineError(`${where}.kind is invalid`)
  const target = value.target
  if (typeof target !== "string" || target.trim() === "") throw new QualityBaselineError(`${where}.target is required`)
  const cases = nonNegativeInteger(value.cases, `${where}.cases`)
  const cleanCases = nonNegativeInteger(value.cleanCases, `${where}.cleanCases`)
  const defectCases = nonNegativeInteger(value.defectCases, `${where}.defectCases`)
  if (cleanCases + defectCases !== cases) {
    throw new QualityBaselineError(`${where} counts do not add up: ${cleanCases} + ${defectCases} != ${cases}`)
  }
  const precision = ratioOrNull(value.precision, `${where}.precision`)
  const recall = ratioOrNull(value.recall, `${where}.recall`)
  const fpsr = ratioOrNull(value.fpsr, `${where}.fpsr`)
  if (cases === 0 && (precision !== null || recall !== null || fpsr !== null)) {
    throw new QualityBaselineError(`${where} has metrics without a corpus`)
  }
  return {
    kind: kind as BaselineScopeKind,
    target,
    cases,
    cleanCases,
    defectCases,
    precision,
    recall,
    fpsr,
  }
}

function parseRecord(value: unknown, index: number): QualityBaselineRecord {
  const where = `quality baseline record ${index}`
  if (!isRecord(value)) throw new QualityBaselineError(`${where} must be an object`)
  for (const key of Object.keys(value)) {
    if (!RECORD_FIELDS.has(key)) throw new QualityBaselineError(`${where} has an unknown field: ${key}`)
  }
  const id = value.id
  if (typeof id !== "string" || !/^qg_[0-9a-f]{16}$/.test(id)) {
    throw new QualityBaselineError(`${where}.id is invalid`)
  }
  if (!Array.isArray(value.scopes)) throw new QualityBaselineError(`${where}.scopes must be an array`)
  if (!Array.isArray(value.gaps) || value.gaps.some((gap) => typeof gap !== "string" || gap.trim() === "")) {
    throw new QualityBaselineError(`${where}.gaps must be a string array`)
  }
  const seen = new Set<string>()
  const scopes = value.scopes.map((scope, scopeIndex) => {
    const parsed = parseScope(scope, `${where}.scopes[${scopeIndex}]`)
    const key = `${parsed.kind}:${parsed.target}`
    if (seen.has(key)) throw new QualityBaselineError(`${where} repeats scope ${key}`)
    seen.add(key)
    return parsed
  })
  return {
    id,
    targets: parseTargets(value.targets),
    overall: parseScope(value.overall, `${where}.overall`),
    scopes,
    gaps: [...value.gaps].sort(),
  }
}

/** Parse `{ "version": 1, "runs": [...] }` or a bare array. */
export function parseQualityBaseline(json: string): QualityBaselineRecord[] {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch (error) {
    throw new QualityBaselineError(
      `invalid quality baseline JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const runs = Array.isArray(data)
    ? data
    : isRecord(data) && Array.isArray(data.runs)
      ? data.runs
      : undefined
  if (!runs) throw new QualityBaselineError('expected a JSON array or an object with a "runs" array')
  if (!Array.isArray(data) && isRecord(data) && "version" in data && data.version !== BASELINE_VERSION) {
    throw new QualityBaselineError(`unsupported quality baseline version: ${String(data.version)}`)
  }
  const seen = new Set<string>()
  return runs.map((item, index) => {
    const record = parseRecord(item, index)
    if (seen.has(record.id)) throw new QualityBaselineError(`duplicate quality baseline record id: ${record.id}`)
    seen.add(record.id)
    return record
  })
}

export function serializeQualityBaseline(runs: readonly QualityBaselineRecord[]): string {
  return `${JSON.stringify({ version: BASELINE_VERSION, runs }, null, 2)}\n`
}

/** Stable id from the compared payload only; targets are part of the identity. */
export function qualityBaselineId(payload: Omit<QualityBaselineRecord, "id">): string {
  return `qg_${createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16)}`
}

export interface QualityBaselineStore {
  load(): QualityBaselineRecord[]
  save(runs: readonly QualityBaselineRecord[]): void
}

export function createMemoryQualityBaselineStore(
  seed: readonly QualityBaselineRecord[] = [],
): QualityBaselineStore {
  let runs = [...seed]
  return {
    load: () => [...runs],
    save: (next) => {
      runs = [...next]
    },
  }
}

/** File store; a missing file is an empty history and writes are atomic. */
export function createFileQualityBaselineStore(path: string): QualityBaselineStore {
  return {
    load: () => (existsSync(path) ? parseQualityBaseline(readFileSync(path, "utf-8")) : []),
    save: (runs) => {
      const parent = dirname(path)
      if (parent && !existsSync(parent)) mkdirSync(parent, { recursive: true })
      const temporary = `${path}.tmp-${process.pid}`
      writeFileSync(temporary, serializeQualityBaseline(runs), "utf-8")
      renameSync(temporary, path)
    },
  }
}

export function qualityBaselinePath(root: string = process.cwd()): string {
  return join(root, DEFAULT_QUALITY_BASELINE_PATH)
}

function value(scope: QualityBaselineScope, key: "precision" | "recall" | "fpsr"): number | null {
  return scope[key]
}

function worsened(direction: "lower" | "higher", current: number, baseline: number): boolean {
  const delta = current - baseline
  if (Math.abs(delta) <= TREND_EPSILON) return false
  return direction === "lower" ? delta > 0 : delta < 0
}

const COMPARED: ReadonlyArray<{ key: QualityRegressionMetric; direction: "lower" | "higher" }> = [
  { key: "precision", direction: "higher" },
  { key: "recall", direction: "higher" },
  { key: "fpsr", direction: "lower" },
]

/**
 * Compare the current record with the previous one.
 *
 * Only metrics both records could derive are compared; a metric that was null
 * before and is defined now is new evidence, not a regression. A scope that was
 * covered before and is now a gap is a coverage regression even if no number
 * moved, because the gate lost the ability to measure it.
 */
export function compareQualityBaseline(
  current: QualityBaselineRecord,
  previous: QualityBaselineRecord | undefined,
): QualityBaselineComparison {
  const regressions: QualityRegression[] = []
  const coverageRegressions: string[] = []
  const newScopes: string[] = []
  if (!previous) {
    // Nothing to compare against: every scope is new and therefore unchecked by
    // the trend, never "improved".
    return {
      previousId: null,
      currentId: current.id,
      regressions,
      coverageRegressions,
      newScopes: ["overall:overall", ...current.scopes.map((scope) => `${scope.kind}:${scope.target}`)],
    }
  }

  const previousScopes = new Map<string, QualityBaselineScope>(
    previous.scopes.map((scope) => [`${scope.kind}:${scope.target}`, scope] as const),
  )
  const currentKeys = new Set<string>()
  const compareScope = (scope: QualityBaselineScope, before: QualityBaselineScope | undefined): void => {
    if (scope.cases === 0) return
    if (!before) return
    if (before.cases === 0) return
    for (const compared of COMPARED) {
      const now = value(scope, compared.key)
      const was = value(before, compared.key)
      if (now === null || was === null) continue
      if (worsened(compared.direction, now, was)) {
        regressions.push({
          kind: scope.kind,
          target: scope.target,
          metric: compared.key,
          current: now,
          baseline: was,
        })
      }
    }
  }

  compareScope(current.overall, previous.overall)
  for (const scope of current.scopes) {
    const key = `${scope.kind}:${scope.target}`
    currentKeys.add(key)
    const before = previousScopes.get(key)
    if (!before) {
      newScopes.push(key)
      continue
    }
    if (scope.cases === 0 && before.cases > 0) coverageRegressions.push(`${key}: covered before, now a gap`)
    compareScope(scope, before)
  }
  for (const [key, before] of previousScopes) {
    if (currentKeys.has(key) || before.cases === 0) continue
    coverageRegressions.push(`${key}: previously covered, no longer measured`)
  }

  return {
    previousId: previous.id,
    currentId: current.id,
    regressions,
    coverageRegressions,
    newScopes,
  }
}

export interface QualityBaselineUpdate {
  record: QualityBaselineRecord
  comparison: QualityBaselineComparison
  runs: QualityBaselineRecord[]
  /** False when an identical record already ended the history. */
  appended: boolean
}

/** Append one record; an identical record is idempotent. */
export function recordQualityBaseline(
  store: QualityBaselineStore,
  record: QualityBaselineRecord,
): QualityBaselineUpdate {
  const runs = store.load()
  const last = runs[runs.length - 1]
  if (last?.id === record.id) {
    return {
      record,
      comparison: compareQualityBaseline(record, runs[runs.length - 2]),
      runs,
      appended: false,
    }
  }
  const next = [...runs, record]
  store.save(next)
  return {
    record,
    comparison: compareQualityBaseline(record, last),
    runs: next,
    appended: true,
  }
}
