/**
 * Persistent audit result cache.
 *
 * The audit used to re-read and re-analyse the whole tree on every run. The
 * file hash, the rule version and the graph hash of the file's zone are enough
 * to know whether a previous result is still valid, so an unchanged re-run
 * costs zero detector calls (and therefore zero tokens for a semantic
 * detector):
 *
 *   key = sha256(path, file hash, rule version, graph hash)
 *
 * Every part of the key is part of the invalidation contract:
 *   - `fileHash` changes when the file content changes;
 *   - `ruleVersion` changes when any detector that produced the cached
 *     findings changes (see `incremental-run.ts` `ruleVersionDigest`);
 *   - `graphHash` changes when the graph around the file changes, including
 *     the content of its callers/callees (see `incremental.ts`
 *     `zoneGraphHash`).
 *
 * The store format is versioned. A cache written by another format version is
 * discarded instead of guessed at; a malformed entry from the current version
 * fails loudly instead of silently accepting a partial result as checked.
 */

import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { isAuditFinding, type AuditFinding } from "./finding"

export const AUDIT_CACHE_VERSION = 2

export class AuditCacheError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AuditCacheError"
  }
}

export interface AuditCacheKeyInput {
  /** Repository-relative path, forward slashes. */
  path: string
  /** SHA-256 of the file content. */
  fileHash: string
  /** Digest of every detector id and version that ran for the file. */
  ruleVersion: string
  /** Hash of the file zone's graph topology and member content. */
  graphHash: string
}

export interface AuditCacheEntry extends AuditCacheKeyInput {
  findings: AuditFinding[]
  /**
   * Optional caller payload tied to the key (for example the workflow run's
   * target list). It is opaque to the cache: validated as a string, never
   * interpreted, and never part of the key.
   */
  meta?: string
}

function normalizePath(value: string): string {
  return value.trim().replace(/\\/g, "/").replace(/^\.\//, "")
}

function normalizeKeyPart(value: string, label: string): string {
  const trimmed = value.trim()
  if (!trimmed) throw new AuditCacheError(`audit cache key requires a non-empty ${label}`)
  return trimmed
}

/**
 * Stable cache key. JSON encoding is used instead of string concatenation so a
 * separator inside one component cannot collide with another component.
 */
export function auditCacheKey(input: AuditCacheKeyInput): string {
  const payload = JSON.stringify([
    normalizePath(input.path),
    normalizeKeyPart(input.fileHash, "file hash"),
    normalizeKeyPart(input.ruleVersion, "rule version"),
    normalizeKeyPart(input.graphHash, "graph hash"),
  ])
  return createHash("sha256").update(payload).digest("hex")
}

function isEntry(value: unknown): value is AuditCacheEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const entry = value as Record<string, unknown>
  if (
    typeof entry.path !== "string" ||
    entry.path.trim() === "" ||
    typeof entry.fileHash !== "string" ||
    entry.fileHash.trim() === "" ||
    typeof entry.ruleVersion !== "string" ||
    entry.ruleVersion.trim() === "" ||
    typeof entry.graphHash !== "string" ||
    entry.graphHash.trim() === "" ||
    !Array.isArray(entry.findings) ||
    (entry.meta !== undefined && typeof entry.meta !== "string")
  ) {
    return false
  }
  return (entry.findings as unknown[]).every(isAuditFinding)
}

interface CacheFile {
  version: number
  entries: AuditCacheEntry[]
}

/**
 * Parse a cache file. A different store version is a deliberate invalidation
 * (return `[]`); a malformed entry in the current version is corruption and
 * throws, because treating it as checked would hide unchecked work.
 */
export function parseCache(json: string): AuditCacheEntry[] {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new AuditCacheError(`invalid audit cache JSON: ${reason}`)
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new AuditCacheError("audit cache must be an object")
  }
  const record = data as Record<string, unknown>
  if (typeof record.version !== "number") throw new AuditCacheError("audit cache requires a numeric version")
  if (record.version !== AUDIT_CACHE_VERSION) return []
  if (!Array.isArray(record.entries)) throw new AuditCacheError('audit cache requires an "entries" array')
  return record.entries.map((entry, index) => {
    if (!isEntry(entry)) throw new AuditCacheError(`invalid audit cache entry at index ${index}`)
    return {
      path: normalizePath(entry.path),
      fileHash: entry.fileHash,
      ruleVersion: entry.ruleVersion,
      graphHash: entry.graphHash,
      findings: entry.findings,
      ...(entry.meta !== undefined ? { meta: entry.meta } : {}),
    }
  })
}

function copyFindings(findings: readonly AuditFinding[]): AuditFinding[] {
  return findings.map((finding) => ({ ...finding, evidence: [...finding.evidence] }))
}

/**
 * The cache store. `storePath` is injectable; `AuditCache.memory()` is the
 * no-persistence variant used when a caller does not name a file. Entries are
 * keyed by `auditCacheKey`; one current entry per path is kept, so a changed
 * file replaces its stale record instead of growing the store forever.
 */
export class AuditCache {
  private readonly entriesByKey = new Map<string, AuditCacheEntry>()
  private changed = false

  private constructor(
    private readonly storePath?: string,
    entries: readonly AuditCacheEntry[] = [],
  ) {
    for (const entry of entries) this.put(entry, false)
  }

  /**
   * Load a persistent cache; a missing file is an empty cache.
   *
   * A cache is disposable derived state: a torn write, a foreign store version
   * or a malformed entry must not fail the audit. Such a store degrades to a
   * cold cache and the files are checked again. `parseCache` still validates
   * strictly for callers that need the raw format contract.
   */
  static load(storePath: string): AuditCache {
    if (!existsSync(storePath)) return new AuditCache(storePath)
    try {
      return new AuditCache(storePath, parseCache(readFileSync(storePath, "utf-8")))
    } catch {
      return new AuditCache(storePath)
    }
  }

  /** In-memory cache without a store path (`save()` is a no-op). */
  static memory(): AuditCache {
    return new AuditCache()
  }

  get(input: AuditCacheKeyInput): AuditFinding[] | undefined {
    return this.getEntry(input)?.findings
  }

  /** The whole entry for a key, including its optional `meta` payload. */
  getEntry(input: AuditCacheKeyInput): AuditCacheEntry | undefined {
    const entry = this.entriesByKey.get(auditCacheKey(input))
    if (!entry) return undefined
    return {
      path: entry.path,
      fileHash: entry.fileHash,
      ruleVersion: entry.ruleVersion,
      graphHash: entry.graphHash,
      findings: copyFindings(entry.findings),
      ...(entry.meta !== undefined ? { meta: entry.meta } : {}),
    }
  }

  has(input: AuditCacheKeyInput): boolean {
    return this.entriesByKey.has(auditCacheKey(input))
  }

  set(input: AuditCacheKeyInput, findings: readonly AuditFinding[], meta?: string): void {
    this.put(
      {
        ...input,
        path: normalizePath(input.path),
        findings: copyFindings(findings),
        ...(meta !== undefined ? { meta } : {}),
      },
      true,
    )
  }

  entries(): AuditCacheEntry[] {
    return [...this.entriesByKey.values()]
      .map((entry) => ({
        ...entry,
        findings: copyFindings(entry.findings),
        ...(entry.meta !== undefined ? { meta: entry.meta } : {}),
      }))
      .sort((a, b) => a.path.localeCompare(b.path))
  }

  get size(): number {
    return this.entriesByKey.size
  }

  get path(): string | undefined {
    return this.storePath
  }

  /** True when `set` was called since the last save (or load). */
  get dirty(): boolean {
    return this.changed
  }

  /**
   * Persist the cache atomically; no-op for an in-memory store or a pure-hit
   * run (nothing changed since load). Write-then-rename in the same directory
   * means a crash mid-write cannot truncate the previous store.
   */
  save(): void {
    if (!this.storePath || !this.changed) return
    const file: CacheFile = { version: AUDIT_CACHE_VERSION, entries: this.entries() }
    mkdirSync(dirname(this.storePath), { recursive: true })
    const temporary = `${this.storePath}.tmp-${process.pid}`
    try {
      writeFileSync(temporary, JSON.stringify(file, null, 2) + "\n", "utf-8")
      renameSync(temporary, this.storePath)
    } catch (error) {
      rmSync(temporary, { force: true })
      throw error
    }
    this.changed = false
  }

  private put(entry: AuditCacheEntry, markDirty: boolean): void {
    const key = auditCacheKey(entry)
    // One record per path: a new file hash or graph hash supersedes the old one.
    for (const [existingKey, existing] of this.entriesByKey) {
      if (existing.path !== entry.path) continue
      this.entriesByKey.delete(existingKey)
    }
    this.entriesByKey.set(key, entry)
    if (markDirty) this.changed = true
  }
}
