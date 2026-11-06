/**
 * Budgeted incremental audit runner.
 *
 * This is the seam where a detector — deterministic or semantic — is invoked
 * per file under a hard token and time budget, with the persistent cache in
 * front of it. Three guarantees follow:
 *
 *   1. An unchanged re-run makes zero detector calls: the cache key
 *      `(file hash, rule version, graph hash)` hits, so a semantic detector
 *      (the only kind that spends tokens) is never entered. Tests count this
 *      explicitly.
 *   2. On budget exhaustion the run stops before the next expensive check and
 *      returns a report that names its coverage and every unchecked
 *      `(file, detector)` pair. It never reports "clean"; the exit code is
 *      `AUDIT_BUDGET_EXHAUSTED_EXIT_CODE` (3).
 *   3. Diff-mode targets are the changed files plus their graph callers and
 *      callees (`incremental.ts`), so a one-file change never re-audits the
 *      untouched remainder.
 *
 * The detector contract carries its own token estimate so the budget can stop
 * *before* overrunning, and reports actual usage and LLM calls so the audit
 * report is honest about what was spent.
 */

import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { FindingDetector } from "./finding"
import { dedupeFindings, type AuditFinding } from "./finding"
import { buildAstGraph } from "../knowledge-graph/ast"
import type { GraphSnapshot } from "../knowledge-graph/provider"
import { AuditCache } from "./cache"
import { isStructuredPath, listAuditSourceFiles } from "./capability"
import {
  buildGraphIndex,
  graphNeighbors,
  hashFileContent,
  incrementalTargets,
  zoneGraphHash,
} from "./incremental"

export const AUDIT_EXIT_CLEAN = 0
export const AUDIT_EXIT_FINDINGS = 1
export const AUDIT_EXIT_INCOMPLETE = 2
export const AUDIT_EXIT_BUDGET_EXHAUSTED = 3

/** Explicit exit code for "budget exhausted, partially checked". */
export const AUDIT_BUDGET_EXHAUSTED_EXIT_CODE = AUDIT_EXIT_BUDGET_EXHAUSTED

export class IncrementalAuditError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "IncrementalAuditError"
  }
}

export interface AuditBudget {
  /** Hard cap on tokens; the next check is refused when its estimate would exceed it. */
  maxTokens: number
  /** Hard cap on wall-clock milliseconds. */
  maxDurationMs: number
}

export interface AuditDetectorInput {
  root: string
  /** Repository-relative path, forward slashes. */
  path: string
  source: string
  /** The knowledge graph the run is auditing. */
  graph: GraphSnapshot
  /** Direct callers/callees of `path`, inside the audit scope. */
  neighbors: readonly string[]
}

export interface AuditDetectorResult {
  findings: readonly AuditFinding[]
  /** Actual tokens spent; defaults to the declared estimate. */
  tokensUsed?: number
  /** Actual LLM calls made; defaults to 0 (a deterministic detector makes none). */
  llmCalls?: number
}

/**
 * One detector plugged into the incremental runner. A semantic detector is the
 * only one expected to make LLM calls; it declares `estimatedTokens` so the
 * budget can refuse to start it, and returns `llmCalls` so the run can prove a
 * cache hit cost zero calls.
 */
export interface AuditDetector {
  /** Stable id, e.g. `semantic/n-plus-one`. */
  id: string
  /** Semver of this detector revision; participates in the cache key. */
  version: string
  detector: FindingDetector
  /** Tokens charged before one file is checked. Default 0. */
  estimatedTokens?: number
  run(input: AuditDetectorInput): Promise<AuditDetectorResult> | AuditDetectorResult
}

export interface IncrementalAuditOptions {
  root: string
  detectors: readonly AuditDetector[]
  budget: AuditBudget
  /**
   * Changed files (repository-relative). Non-empty selects diff-mode; empty
   * selects a full-scope run, whose cache hits make an unchanged re-run free.
   */
  changed?: readonly string[]
  /** Persistent cache file; omitted means an in-memory cache. */
  cachePath?: string
  /** Pre-built graph; built from `files` when omitted. */
  graph?: GraphSnapshot
  /** Audit scope; defaults to every structured source file under `root`. */
  files?: readonly string[]
  /** Test seam: source reader. Defaults to `readFileSync` under `root`. */
  readSource?: (path: string) => string
  /** Test seam: clock in epoch milliseconds. */
  now?: () => number
}

export type UncheckedReason = "token-budget" | "time-budget" | "detector-error" | "unreadable"

export interface UncheckedWork {
  path: string
  detectorId: string
  reason: UncheckedReason
  /** Error text for `detector-error`, or the unreadable reason. */
  detail?: string
}

export interface AuditCoverage {
  /** Files in this run's target set. */
  totalFiles: number
  /** Files whose every detector completed (a cache hit counts as complete). */
  checkedFiles: string[]
  /** Files with at least one unchecked detector. */
  uncheckedFiles: string[]
  totalChecks: number
  completedChecks: number
  /** Every unchecked `(file, detector)` pair, in target order. */
  unchecked: UncheckedWork[]
}

export type BudgetStopReason = "tokens" | "time" | null

export interface AuditBudgetReport {
  maxTokens: number
  tokensUsed: number
  maxDurationMs: number
  elapsedMs: number
  exhausted: boolean
  reason: BudgetStopReason
}

export interface IncrementalAuditReport {
  findings: AuditFinding[]
  coverage: AuditCoverage
  budget: AuditBudgetReport
  llmCalls: number
  cacheHits: number
  cacheMisses: number
  /** True when every target was checked and no detector failed. */
  complete: boolean
  exitCode: number
}

/** Stable digest of every detector revision; the `ruleVersion` cache-key part. */
export function ruleVersionDigest(detectors: readonly Pick<AuditDetector, "id" | "version">[]): string {
  return detectors
    .map((detector) => {
      const id = detector.id.trim()
      const version = detector.version.trim()
      if (!id) throw new IncrementalAuditError("audit detector requires a non-empty id")
      if (!version) throw new IncrementalAuditError(`audit detector ${id} requires a non-empty version`)
      return `${id}@${version}`
    })
    .sort()
    .join(",")
}

function normalizePath(value: string): string {
  return value.trim().replace(/\\/g, "/").replace(/^\.\//, "")
}

function sortFindings(findings: readonly AuditFinding[]): AuditFinding[] {
  return [...findings].sort(
    (a, b) =>
      a.ruleId.localeCompare(b.ruleId) ||
      a.path.localeCompare(b.path) ||
      a.line - b.line ||
      a.id.localeCompare(b.id),
  )
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function validateBudget(budget: AuditBudget): void {
  if (!Number.isFinite(budget.maxTokens) || budget.maxTokens < 0) {
    throw new IncrementalAuditError("audit budget requires a non-negative maxTokens")
  }
  if (!Number.isFinite(budget.maxDurationMs) || budget.maxDurationMs < 0) {
    throw new IncrementalAuditError("audit budget requires a non-negative maxDurationMs")
  }
}

/**
 * Run the detectors over the target set and return findings plus an honest
 * coverage/budget report. Budget exhaustion is a first-class outcome, not an
 * error: the caller gets the partial findings, the unchecked list and exit 3.
 */
export async function runIncrementalAudit(options: IncrementalAuditOptions): Promise<IncrementalAuditReport> {
  validateBudget(options.budget)
  if (options.detectors.length === 0) throw new IncrementalAuditError("incremental audit requires at least one detector")
  const now = options.now ?? Date.now
  const startedAt = now()
  const readSource = options.readSource ?? ((path: string) => readFileSync(join(options.root, path), "utf-8"))
  const files = (options.files ?? listAuditSourceFiles(options.root).filter(isStructuredPath))
    .map((file) => normalizePath(file))
    .filter(Boolean)
    .sort()
  const available = new Set(files)
  const graph = options.graph ?? (await buildAstGraph(options.root, { files }))
  const index = buildGraphIndex(graph)
  const changed = (options.changed ?? []).map((file) => normalizePath(file)).filter(Boolean)
  const targets = changed.length > 0 ? incrementalTargets(changed, index, available) : files
  const detectors = options.detectors
  const ruleVersion = ruleVersionDigest(detectors)
  const cache = options.cachePath ? AuditCache.load(options.cachePath) : AuditCache.memory()

  const hashes = new Map<string, string>()
  const hashFor = (path: string): string => {
    const known = hashes.get(path)
    if (known !== undefined) return known
    try {
      const hash = hashFileContent(readSource(path))
      hashes.set(path, hash)
      return hash
    } catch {
      hashes.set(path, "unreadable")
      return "unreadable"
    }
  }

  const findings: AuditFinding[] = []
  const checkedFiles = new Set<string>()
  const uncheckedFiles = new Set<string>()
  const unchecked = new Map<string, UncheckedWork>()
  let tokensUsed = 0
  let llmCalls = 0
  let cacheHits = 0
  let cacheMisses = 0
  let completedChecks = 0
  let exhausted = false
  let stopReason: BudgetStopReason = null
  let detectorFailure = false

  const timeExhausted = (): boolean => now() - startedAt >= options.budget.maxDurationMs

  const markUnchecked = (path: string, detectorId: string, reason: UncheckedReason, detail?: string): void => {
    const key = `${path}\u0000${detectorId}\u0000${reason}`
    if (!unchecked.has(key)) unchecked.set(key, detail ? { path, detectorId, reason, detail } : { path, detectorId, reason })
    uncheckedFiles.add(path)
  }

  const markRemaining = (targetIndex: number, detectorIndex: number, reason: UncheckedReason): void => {
    for (let i = targetIndex; i < targets.length; i++) {
      const target = targets[i]
      if (!target) continue
      const start = i === targetIndex ? detectorIndex : 0
      for (let j = start; j < detectors.length; j++) {
        const detector = detectors[j]
        if (!detector) continue
        markUnchecked(target, detector.id, reason)
      }
    }
  }

  for (let i = 0; i < targets.length; i++) {
    const path = targets[i]
    if (!path) continue
    if (timeExhausted()) {
      exhausted = true
      stopReason ??= "time"
      markRemaining(i, 0, "time-budget")
      break
    }

    let source: string
    try {
      source = readSource(path)
    } catch (error) {
      detectorFailure = true
      for (const detector of detectors) markUnchecked(path, detector.id, "unreadable", errorMessage(error))
      continue
    }
    const fileHash = hashFileContent(source)
    hashes.set(path, fileHash)

    const keyInput = {
      path,
      fileHash,
      ruleVersion,
      graphHash: zoneGraphHash(path, index, hashFor),
    }
    const cached = cache.get(keyInput)
    if (cached) {
      findings.push(...cached)
      checkedFiles.add(path)
      cacheHits += 1
      completedChecks += detectors.length
      continue
    }
    cacheMisses += 1

    const local: AuditFinding[] = []
    let fullyChecked = true
    let stopped = false
    for (let j = 0; j < detectors.length; j++) {
      const detector = detectors[j]
      if (!detector) continue
      if (timeExhausted()) {
        exhausted = true
        stopReason ??= "time"
        fullyChecked = false
        stopped = true
        markRemaining(i, j, "time-budget")
        break
      }
      const estimate = Math.max(0, detector.estimatedTokens ?? 0)
      if (tokensUsed + estimate > options.budget.maxTokens) {
        exhausted = true
        stopReason ??= "tokens"
        fullyChecked = false
        stopped = true
        markRemaining(i, j, "token-budget")
        break
      }
      try {
        const result = await detector.run({
          root: options.root,
          path,
          source,
          graph,
          neighbors: graphNeighbors(path, index).filter((neighbor) => available.has(neighbor)),
        })
        local.push(...result.findings)
        tokensUsed += result.tokensUsed ?? estimate
        llmCalls += result.llmCalls ?? 0
        completedChecks += 1
      } catch (error) {
        detectorFailure = true
        fullyChecked = false
        markUnchecked(path, detector.id, "detector-error", errorMessage(error))
      }

      // A detector may spend more than it estimated. Once the actual total is
      // over the cap, stop scheduling even a "free-looking" next check: the
      // budget is a ceiling on spend, not on the size of an estimate.
      const remaining = j + 1 < detectors.length || i + 1 < targets.length
      if (remaining && tokensUsed > options.budget.maxTokens) {
        exhausted = true
        stopReason ??= "tokens"
        // Every detector of the current file ran: its result is complete and
        // cacheable even though the spend cap is exhausted for the rest.
        if (j + 1 < detectors.length) fullyChecked = false
        stopped = true
        markRemaining(i, j + 1, "token-budget")
        break
      }
    }

    findings.push(...local)
    if (fullyChecked) {
      cache.set(keyInput, local)
      checkedFiles.add(path)
    } else {
      uncheckedFiles.add(path)
    }
    if (stopped) break
  }

  cache.save()

  const deduped = sortFindings(dedupeFindings(findings))
  const elapsedMs = Math.max(0, now() - startedAt)
  const exitCode = exhausted
    ? AUDIT_EXIT_BUDGET_EXHAUSTED
    : detectorFailure || unchecked.size > 0
      ? AUDIT_EXIT_INCOMPLETE
      : deduped.length > 0
        ? AUDIT_EXIT_FINDINGS
        : AUDIT_EXIT_CLEAN

  return {
    findings: deduped,
    coverage: {
      totalFiles: targets.length,
      checkedFiles: [...checkedFiles].sort(),
      uncheckedFiles: [...uncheckedFiles].sort(),
      totalChecks: targets.length * detectors.length,
      completedChecks,
      // Target order is meaningful for a report; preserve it.
      unchecked: [...unchecked.values()].sort(
        (a, b) =>
          targets.indexOf(a.path) - targets.indexOf(b.path) ||
          a.detectorId.localeCompare(b.detectorId) ||
          a.reason.localeCompare(b.reason),
      ),
    },
    budget: {
      maxTokens: options.budget.maxTokens,
      tokensUsed,
      maxDurationMs: options.budget.maxDurationMs,
      elapsedMs,
      exhausted,
      reason: stopReason,
    },
    llmCalls,
    cacheHits,
    cacheMisses,
    complete: !exhausted && !detectorFailure && unchecked.size === 0,
    exitCode,
  }
}
