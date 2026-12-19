/**
 * Batch-review answer cache: the same question must not cost twice.
 *
 * The key is the scope hash (combined diff + contracts) plus the model
 * identity. A different batch, a different contract list or a different model
 * is a different question, so a cached verdict can never be replayed for it.
 *
 * Only a completed run is cached: `skipped` never reaches the cache (it spent
 * nothing and must stay attributable to its recorded reason), and `unchecked`
 * is never cached (it describes a failure, not an answer). A malformed file
 * starts from an empty cache instead of replaying a stranger's findings.
 */

import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { BATCH_REVIEW_STATUSES, type BatchClaimRejection, type BatchReviewFinding } from "./reviewer"
import { BATCH_REVIEW_DOMAINS, type BatchReviewDomain } from "./scope"

export const BATCH_REVIEW_CACHE_PATH = ".nocowboy/audit/batch-review-cache.json"
const CACHE_VERSION = 1

/** A completed answer worth replaying. */
export interface BatchCachedAnswer {
  status: "pass" | "blocked"
  findings: BatchReviewFinding[]
  rejected: BatchClaimRejection[]
  specialists: BatchReviewDomain[]
  /** Specialists that failed; an answer with an unchecked domain is not clean. */
  uncheckedDomains: BatchReviewDomain[]
}

export interface BatchReviewCache {
  get(key: string): BatchCachedAnswer | undefined
  set(key: string, answer: BatchCachedAnswer): void
  save(): void
  size(): number
}

/** Stable cache key: scope hash (diff + contracts) + the model that answered. */
export function batchReviewCacheKey(input: { scopeHash: string; model: string }): string {
  const model = input.model.trim()
  if (!model) throw new Error("batch-review cache requires a model identity; an unattributed answer cannot be replayed")
  return createHash("sha256").update(`${input.scopeHash}\u0000${model}`).digest("hex")
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== ""
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1
}

function isNonEmptyArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.length > 0
}

function isFinding(value: unknown): value is BatchReviewFinding {
  if (!isRecord(value)) return false
  return (
    typeof value.id === "string" &&
    value.id.startsWith("af_") &&
    isNonEmptyString(value.path) &&
    isPositiveInteger(value.line) &&
    isNonEmptyString(value.quote) &&
    isNonEmptyString(value.reasoning) &&
    isNonEmptyString(value.message) &&
    typeof value.severity === "string" &&
    typeof value.confidence === "string" &&
    isNonEmptyArray(value.evidence) &&
    isNonEmptyArray(value.affectedItems) &&
    typeof value.blocking === "boolean"
  )
}

function isRejection(value: unknown): value is BatchClaimRejection {
  return !!value && typeof value === "object" && !Array.isArray(value) && Array.isArray((value as { problems?: unknown }).problems)
}

function parseAnswer(value: unknown): BatchCachedAnswer | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (record.status !== "pass" && record.status !== "blocked") return undefined
  if (!(BATCH_REVIEW_STATUSES as readonly string[]).includes(record.status)) return undefined
  if (!Array.isArray(record.findings) || !record.findings.every(isFinding)) return undefined
  if (!Array.isArray(record.rejected) || !record.rejected.every(isRejection)) return undefined
  const domains = Array.isArray(record.specialists)
    ? record.specialists.filter((domain): domain is BatchReviewDomain => (BATCH_REVIEW_DOMAINS as readonly string[]).includes(domain as string))
    : []
  const uncheckedDomains = Array.isArray(record.uncheckedDomains)
    ? record.uncheckedDomains.filter((domain): domain is BatchReviewDomain =>
        (BATCH_REVIEW_DOMAINS as readonly string[]).includes(domain as string),
      )
    : []
  return { status: record.status, findings: record.findings, rejected: record.rejected, specialists: domains, uncheckedDomains }
}

/** In-memory cache for a single process (tests, one queue run). */
export function createMemoryBatchReviewCache(): BatchReviewCache {
  const entries = new Map<string, BatchCachedAnswer>()
  return {
    get: (key) => entries.get(key),
    set: (key, answer) => {
      entries.set(key, answer)
    },
    save: () => {},
    size: () => entries.size,
  }
}

interface CacheFile {
  version: number
  model: string
  entries: Record<string, BatchCachedAnswer>
}

/**
 * File-backed cache. Write-through: an interrupted run keeps every completed
 * answer and the next run resumes from there.
 */
export function openBatchReviewCache(root: string, model: string): BatchReviewCache {
  const identity = model.trim()
  if (!identity) throw new Error("batch-review cache requires a model identity")
  const file = join(root, BATCH_REVIEW_CACHE_PATH)
  let entries = new Map<string, BatchCachedAnswer>()
  if (existsSync(file)) {
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<CacheFile>
      if (raw.version === CACHE_VERSION && raw.model === identity && raw.entries && typeof raw.entries === "object") {
        for (const [key, value] of Object.entries(raw.entries)) {
          const answer = parseAnswer(value)
          if (answer) entries.set(key, answer)
        }
      }
    } catch {
      entries = new Map()
    }
  }
  let dirty = false
  const save = () => {
    if (!dirty) return
    try {
      mkdirSync(dirname(file), { recursive: true })
      const body: CacheFile = { version: CACHE_VERSION, model: identity, entries: Object.fromEntries(entries) }
      const temp = `${file}.tmp`
      writeFileSync(temp, `${JSON.stringify(body, null, 2)}\n`, "utf8")
      renameSync(temp, file)
      dirty = false
    } catch {
      // A cache that cannot persist is a slow run, never a wrong verdict.
    }
  }
  return {
    get: (key) => entries.get(key),
    set: (key, answer) => {
      entries.set(key, answer)
      dirty = true
    },
    save,
    size: () => entries.size,
  }
}
