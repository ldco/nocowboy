/**
 * Semantic result cache: resume, incremental audits, and unchanged zones that
 * spend no tokens.
 *
 * The cache is keyed by everything that changes an answer — zone files, context
 * hash, requirement ids *and text*, stack prompts, domain and the model. It is
 * therefore safe to reuse a cached result only when the exact same question
 * would be asked again. A clean entry is as reusable as a finding entry; an
 * unchecked entry is never cached (it describes a failed run, not an answer).
 *
 * Storage is a gitignored JSON file. Writes are write-through, so an interrupted
 * run keeps every completed cell and the next run resumes from there. A
 * malformed file or a model change starts from an empty cache instead of
 * replaying a stranger's answers.
 */

import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { isAuditFinding, type AuditFinding } from "../finding"
import type { SemanticRejection } from "./runner"

/** A semantic result a cache can replay: an answer, never an unchecked run. */
export interface SemanticCachedResult {
  status: "clean" | "findings" | "unchecked"
  reason: string
  findings: AuditFinding[]
  rejected: SemanticRejection[]
}

const SEMANTIC_CACHE_PATH = ".nocowboy/audit/semantic-cache.json"
const CACHE_VERSION = 1
const MAX_ENTRIES = 5000

interface CacheEntry {
  status: "clean" | "findings"
  reason: string
  findings: AuditFinding[]
  rejected: { claim: unknown; problems: string[] }[]
}

interface CacheFile {
  version: number
  /** Model identity; a different model never reuses these answers. */
  model: string
  entries: Record<string, CacheEntry>
}

export interface SemanticCache {
  get(key: string): SemanticCachedResult | undefined
  set(key: string, result: SemanticCachedResult): void
  save(): void
  size(): number
}

/** The fields a cache key is derived from; structural so cache has no cycle. */
interface SemanticCacheInput {
  name: string
  cell?: string
  language: string
  domain?: string
  files: readonly string[]
  context?: { hash: string }
  requirements?: readonly { id: string; text: string }[]
  stacks?: readonly { id: string }[]
}

/**
 * Stable key for a subsystem run. Exported so a test can prove that a changed
 * requirement text or a different model invalidates the entry.
 */
export function semanticCacheIdentity(subsystem: SemanticCacheInput): string {
  return JSON.stringify([
    subsystem.cell ?? subsystem.name,
    subsystem.language,
    subsystem.domain ?? "",
    subsystem.files,
    subsystem.context?.hash ?? "",
    (subsystem.requirements ?? []).map((requirement) => [requirement.id, requirement.text]),
    (subsystem.stacks ?? []).map((stack) => stack.id),
  ])
}

function hashKey(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

function validEntry(value: unknown): value is CacheEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (record.status !== "clean" && record.status !== "findings") return false
  if (typeof record.reason !== "string") return false
  if (!Array.isArray(record.findings) || !record.findings.every(isAuditFinding)) return false
  if (!Array.isArray(record.rejected)) return false
  return record.rejected.every((item) => !!item && typeof item === "object" && Array.isArray((item as { problems?: unknown }).problems))
}

interface OpenSemanticCacheOptions {
  /** Repository-relative path under the audited root. */
  path?: string
  /** Root the path is relative to. */
  root: string
  /** Model identity; required, because a cache without one is not attributable. */
  model: string
  /** Disable persistence (tests and one-off runs). */
  writeThrough?: boolean
}

/** Open (or create) the on-disk cache. A missing or foreign file starts empty. */
export function openSemanticCache(options: OpenSemanticCacheOptions): SemanticCache {
  const path = options.path ?? SEMANTIC_CACHE_PATH
  const full = path.startsWith("/") ? path : `${options.root.replace(/\/$/, "")}/${path}`
  let file: CacheFile = { version: CACHE_VERSION, model: options.model, entries: {} }
  if (existsSync(full)) {
    try {
      const parsed = JSON.parse(readFileSync(full, "utf-8")) as Partial<CacheFile>
      if (parsed.version === CACHE_VERSION && parsed.model === options.model && parsed.entries && typeof parsed.entries === "object") {
        const entries: Record<string, CacheEntry> = {}
        for (const [key, value] of Object.entries(parsed.entries)) {
          if (validEntry(value)) entries[key] = value
        }
        file = { version: CACHE_VERSION, model: options.model, entries }
      }
    } catch {
      // A corrupt cache is not an answer: start empty and overwrite it.
    }
  }

  const writeThrough = options.writeThrough !== false
  const save = (): void => {
    const keys = Object.keys(file.entries)
    if (keys.length > MAX_ENTRIES) {
      for (const key of keys.slice(0, keys.length - MAX_ENTRIES)) delete file.entries[key]
    }
    try {
      mkdirSync(dirname(full), { recursive: true })
      const temp = `${full}.${process.pid}.tmp`
      writeFileSync(temp, JSON.stringify(file, null, 2) + "\n", "utf-8")
      renameSync(temp, full)
    } catch {
      // The cache is an optimization; losing it must not fail an audit.
    }
  }

  return {
    get(key) {
      const entry = file.entries[hashKey(key)]
      if (!entry) return undefined
      return {
        status: entry.status,
        reason: entry.reason,
        findings: entry.findings,
        rejected: entry.rejected,
      }
    },
    set(key, result) {
      if (result.status === "unchecked") return
      file.entries[hashKey(key)] = {
        status: result.status,
        reason: result.reason,
        findings: result.findings,
        rejected: result.rejected,
      }
      if (writeThrough) save()
    },
    save,
    size: () => Object.keys(file.entries).length,
  }
}

/** In-memory cache for tests and embedded runs. */
export function createMemorySemanticCache(): SemanticCache {
  const entries = new Map<string, CacheEntry>()
  return {
    get: (key) => {
      const entry = entries.get(hashKey(key))
      return entry ? { ...entry } : undefined
    },
    set: (key, result) => {
      if (result.status === "unchecked") return
      entries.set(hashKey(key), {
        status: result.status,
        reason: result.reason,
        findings: result.findings,
        rejected: result.rejected,
      })
    },
    save: () => {},
    size: () => entries.size,
  }
}
