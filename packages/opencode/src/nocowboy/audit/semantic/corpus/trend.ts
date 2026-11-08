/**
 * Persisted semantic-corpus trend.
 *
 * The artifact is a stable JSON document under `.nocowboy/audit/`: an append-only
 * list of compared records. It contains no timestamps on purpose — two runs of
 * the same corpus with the same agent and verifier must produce identical bytes,
 * and a regression test may diff the payload without normalising clocks.
 *
 * A duplicate record id is idempotent: re-running an unchanged corpus returns
 * the last record instead of growing the file. A malformed artifact is rejected
 * at the trust boundary, never partially counted.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  compareSemanticTrend,
  createSemanticTrendRecord,
  type SemanticCorpusReport,
  type SemanticScopeStats,
  type SemanticTrendComparison,
  type SemanticTrendRecord,
} from "./metrics"
import type { MetricRatio, MetricSet } from "../../metrics"

const TREND_VERSION = 1

/** Runtime artifact path, relative to the project root. */
export const DEFAULT_SEMANTIC_TREND_PATH = join(".nocowboy", "audit", "semantic-corpus.json")

export function semanticTrendPath(root: string = process.cwd()): string {
  return join(root, DEFAULT_SEMANTIC_TREND_PATH)
}

export class SemanticTrendError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SemanticTrendError"
  }
}

const RECORD_FIELDS = new Set([
  "id",
  "cases",
  "cleanCases",
  "defectCases",
  "findings",
  "falsePositives",
  "caughtDefects",
  "escapedDefects",
  "adversarialTotal",
  "adversarialConfirmed",
  "falseConfirmations",
  "ok",
  "metrics",
  "scopes",
])

const SCOPE_FIELDS = new Set([
  "kind",
  "target",
  "cases",
  "cleanCases",
  "defectCases",
  "findings",
  "falsePositives",
  "caughtDefects",
  "escapedDefects",
  "adversarialTotal",
  "adversarialConfirmed",
  "falseConfirmations",
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function nonNegative(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new SemanticTrendError(`${where} must be a non-negative integer`)
  }
  return value
}

function parseRatio(value: unknown, where: string): MetricRatio {
  if (!isRecord(value)) throw new SemanticTrendError(`${where} must be an object`)
  for (const key of Object.keys(value)) {
    if (!["value", "numerator", "denominator"].includes(key)) {
      throw new SemanticTrendError(`${where} has an unknown field: ${key}`)
    }
  }
  const numerator = nonNegative(value.numerator, `${where}.numerator`)
  const denominator = nonNegative(value.denominator, `${where}.denominator`)
  if (numerator > denominator) throw new SemanticTrendError(`${where} numerator exceeds denominator`)
  if (value.value === null) {
    if (denominator !== 0) throw new SemanticTrendError(`${where}.value is null but the denominator is not zero`)
    return { value: null, numerator, denominator }
  }
  if (typeof value.value !== "number" || !Number.isFinite(value.value)) {
    throw new SemanticTrendError(`${where}.value must be a finite number or null`)
  }
  if (denominator === 0) throw new SemanticTrendError(`${where}.value is set but the denominator is zero`)
  return { value: value.value, numerator, denominator }
}

function parseMetrics(value: unknown, where: string): MetricSet {
  if (!isRecord(value)) throw new SemanticTrendError(`${where} must be an object`)
  for (const key of Object.keys(value)) {
    if (!["der", "adr", "fpsr"].includes(key)) throw new SemanticTrendError(`${where} has an unknown field: ${key}`)
  }
  return {
    der: parseRatio(value.der, `${where}.der`),
    adr: parseRatio(value.adr, `${where}.adr`),
    fpsr: parseRatio(value.fpsr, `${where}.fpsr`),
  }
}

function parseScope(value: unknown, where: string): SemanticScopeStats {
  if (!isRecord(value)) throw new SemanticTrendError(`${where} must be an object`)
  for (const key of Object.keys(value)) {
    if (!SCOPE_FIELDS.has(key)) throw new SemanticTrendError(`${where} has an unknown field: ${key}`)
  }
  const kind = value.kind
  if (kind !== "domain" && kind !== "rule") throw new SemanticTrendError(`${where}.kind is invalid`)
  const target = value.target
  if (typeof target !== "string" || target.trim() === "") throw new SemanticTrendError(`${where}.target is required`)
  return {
    kind,
    target,
    cases: nonNegative(value.cases, `${where}.cases`),
    cleanCases: nonNegative(value.cleanCases, `${where}.cleanCases`),
    defectCases: nonNegative(value.defectCases, `${where}.defectCases`),
    findings: nonNegative(value.findings, `${where}.findings`),
    falsePositives: nonNegative(value.falsePositives, `${where}.falsePositives`),
    caughtDefects: nonNegative(value.caughtDefects, `${where}.caughtDefects`),
    escapedDefects: nonNegative(value.escapedDefects, `${where}.escapedDefects`),
    adversarialTotal: nonNegative(value.adversarialTotal, `${where}.adversarialTotal`),
    adversarialConfirmed: nonNegative(value.adversarialConfirmed, `${where}.adversarialConfirmed`),
    falseConfirmations: nonNegative(value.falseConfirmations, `${where}.falseConfirmations`),
  }
}

function parseRecord(value: unknown, index: number): SemanticTrendRecord {
  const where = `semantic trend record ${index}`
  if (!isRecord(value)) throw new SemanticTrendError(`${where} must be an object`)
  for (const key of Object.keys(value)) {
    if (!RECORD_FIELDS.has(key)) throw new SemanticTrendError(`${where} has an unknown field: ${key}`)
  }
  const id = value.id
  if (typeof id !== "string" || !/^sc_[0-9a-f]{16}$/.test(id)) {
    throw new SemanticTrendError(`${where}.id is invalid`)
  }
  if (!Array.isArray(value.scopes)) throw new SemanticTrendError(`${where}.scopes must be an array`)
  const record = {
    cases: nonNegative(value.cases, `${where}.cases`),
    cleanCases: nonNegative(value.cleanCases, `${where}.cleanCases`),
    defectCases: nonNegative(value.defectCases, `${where}.defectCases`),
    findings: nonNegative(value.findings, `${where}.findings`),
    falsePositives: nonNegative(value.falsePositives, `${where}.falsePositives`),
    caughtDefects: nonNegative(value.caughtDefects, `${where}.caughtDefects`),
    escapedDefects: nonNegative(value.escapedDefects, `${where}.escapedDefects`),
    adversarialTotal: nonNegative(value.adversarialTotal, `${where}.adversarialTotal`),
    adversarialConfirmed: nonNegative(value.adversarialConfirmed, `${where}.adversarialConfirmed`),
    falseConfirmations: nonNegative(value.falseConfirmations, `${where}.falseConfirmations`),
  }
  if (typeof value.ok !== "boolean") throw new SemanticTrendError(`${where}.ok must be a boolean`)
  return {
    id,
    ...record,
    ok: value.ok,
    metrics: parseMetrics(value.metrics, `${where}.metrics`),
    scopes: value.scopes.map((scope, scopeIndex) => parseScope(scope, `${where}.scopes[${scopeIndex}]`)),
  }
}

/** Parse `{ "version": 1, "runs": [...] }` or a bare array. */
export function parseSemanticTrend(json: string): SemanticTrendRecord[] {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch (error) {
    throw new SemanticTrendError(
      `invalid semantic trend JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const runs = Array.isArray(data)
    ? data
    : isRecord(data) && Array.isArray(data.runs)
      ? data.runs
      : undefined
  if (!runs) throw new SemanticTrendError('expected a JSON array or an object with a "runs" array')
  if (!Array.isArray(data) && isRecord(data) && "version" in data && data.version !== TREND_VERSION) {
    throw new SemanticTrendError(`unsupported semantic trend version: ${String(data.version)}`)
  }
  const seen = new Set<string>()
  return runs.map((item, index) => {
    const record = parseRecord(item, index)
    if (seen.has(record.id)) throw new SemanticTrendError(`duplicate semantic trend record id: ${record.id}`)
    seen.add(record.id)
    return record
  })
}

export function serializeSemanticTrend(runs: readonly SemanticTrendRecord[]): string {
  return `${JSON.stringify({ version: TREND_VERSION, runs }, null, 2)}\n`
}

export interface SemanticTrendStore {
  load(): SemanticTrendRecord[]
  save(runs: readonly SemanticTrendRecord[]): void
}

export function createMemorySemanticTrendStore(seed: readonly SemanticTrendRecord[] = []): SemanticTrendStore {
  let runs = [...seed]
  return {
    load: () => [...runs],
    save: (next) => {
      runs = [...next]
    },
  }
}

/** File store; a missing file is an empty history and writes are atomic. */
export function createFileSemanticTrendStore(path: string): SemanticTrendStore {
  return {
    load: () => (existsSync(path) ? parseSemanticTrend(readFileSync(path, "utf-8")) : []),
    save: (runs) => {
      const parent = dirname(path)
      if (parent && !existsSync(parent)) mkdirSync(parent, { recursive: true })
      const temporary = `${path}.tmp-${process.pid}`
      writeFileSync(temporary, serializeSemanticTrend(runs), "utf-8")
      renameSync(temporary, path)
    },
  }
}

export interface SemanticTrendUpdate {
  record: SemanticTrendRecord
  comparison: SemanticTrendComparison
  runs: SemanticTrendRecord[]
}

/**
 * Append one corpus run and compare it with the previous record.
 *
 * An identical record is idempotent: it compares against the run before it and
 * does not append a duplicate. This keeps `CI` re-runs from doubling the trend.
 */
export class SemanticCorpusTrend {
  constructor(private readonly store: SemanticTrendStore) {}

  runs(): SemanticTrendRecord[] {
    return this.store.load()
  }

  record(report: SemanticCorpusReport): SemanticTrendUpdate {
    const record = createSemanticTrendRecord(report)
    const runs = this.store.load()
    const last = runs[runs.length - 1]
    if (last?.id === record.id) {
      return {
        record,
        comparison: compareSemanticTrend(record, runs[runs.length - 2]),
        runs,
      }
    }
    const next = [...runs, record]
    this.store.save(next)
    return {
      record,
      comparison: compareSemanticTrend(record, last),
      runs: next,
    }
  }
}
