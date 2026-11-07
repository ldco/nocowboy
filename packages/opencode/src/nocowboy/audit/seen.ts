/**
 * Cross-run seen state for audit findings.
 *
 * A finding is recomputed on every run, so "have I already reported/promoted
 * this exact defect?" cannot be answered from the current run alone. This store
 * keeps one row per stable finding id under `.nocowboy/audit/` (ignored by every
 * audit scan) and tells the workflow how many findings were already known and
 * how many are new.
 *
 * Only the stable id is load-bearing: line numbers, evidence and severity may
 * change between runs without creating a second identity. The store is
 * disposable derived state — a torn or malformed file degrades to a cold store
 * instead of failing the audit.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { dedupeFindings, type AuditFinding } from "./finding"

/** Repository-relative default location (inside the ignored harness state dir). */
export const AUDIT_SEEN_PATH = ".nocowboy/audit/seen.json"
const AUDIT_SEEN_VERSION = 1

interface AuditSeenEntry {
  id: string
  ruleId: string
  path: string
  /** ISO timestamp of the first run that saw this id. */
  firstSeen: string
  /** ISO timestamp of the most recent run that saw this id. */
  lastSeen: string
}

interface SeenFile {
  version: number
  findings: AuditSeenEntry[]
}

interface SeenDelta {
  /** Findings already present before this run. */
  known: number
  /** Findings recorded for the first time by this run. */
  new: number
}

function isEntry(value: unknown): value is AuditSeenEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const entry = value as Record<string, unknown>
  return (
    typeof entry.id === "string" &&
    entry.id.startsWith("af_") &&
    typeof entry.ruleId === "string" &&
    entry.ruleId.trim() !== "" &&
    typeof entry.path === "string" &&
    entry.path.trim() !== "" &&
    typeof entry.firstSeen === "string" &&
    typeof entry.lastSeen === "string"
  )
}

/**
 * Strict parser for callers that need the format contract. The store's own
 * loader is deliberately forgiving (derived state must not break a run).
 */
export function parseSeen(json: string): AuditSeenEntry[] {
  const data: unknown = JSON.parse(json)
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("audit seen state must be an object")
  const record = data as Record<string, unknown>
  if (record.version !== AUDIT_SEEN_VERSION) return []
  if (!Array.isArray(record.findings)) throw new Error('audit seen state requires a "findings" array')
  return record.findings.map((entry, index) => {
    if (!isEntry(entry)) throw new Error(`invalid audit seen entry at index ${index}`)
    return entry
  })
}

/** One in-memory snapshot of the seen state; `save()` persists it atomically. */
export class AuditSeenState {
  private changed = false

  private constructor(
    private readonly storePath: string | undefined,
    private readonly entries: Map<string, AuditSeenEntry>,
    private readonly now: () => Date,
  ) {}

  static load(storePath: string, now: () => Date = () => new Date()): AuditSeenState {
    if (!existsSync(storePath)) return new AuditSeenState(storePath, new Map(), now)
    try {
      const entries = parseSeen(readFileSync(storePath, "utf-8"))
      return new AuditSeenState(storePath, new Map(entries.map((entry) => [entry.id, entry])), now)
    } catch {
      return new AuditSeenState(storePath, new Map(), now)
    }
  }

  static memory(now: () => Date = () => new Date()): AuditSeenState {
    return new AuditSeenState(undefined, new Map(), now)
  }

  get size(): number {
    return this.entries.size
  }

  has(id: string): boolean {
    return this.entries.has(id)
  }

  ids(): string[] {
    return [...this.entries.keys()].sort()
  }

  /**
   * Record every finding's stable id. Re-running the same finding refreshes
   * `lastSeen` and counts as known; a first sighting counts as new.
   */
  record(findings: readonly AuditFinding[]): SeenDelta {
    const timestamp = this.now().toISOString()
    let known = 0
    let added = 0
    for (const finding of dedupeFindings(findings)) {
      const existing = this.entries.get(finding.id)
      if (existing) {
        known += 1
        if (existing.lastSeen !== timestamp) {
          existing.lastSeen = timestamp
          this.changed = true
        }
        continue
      }
      this.entries.set(finding.id, {
        id: finding.id,
        ruleId: finding.ruleId,
        path: finding.path,
        firstSeen: timestamp,
        lastSeen: timestamp,
      })
      added += 1
      this.changed = true
    }
    return { known, new: added }
  }

  /** Persist atomically; a pure-known re-run with the same timestamp writes nothing. */
  save(): void {
    if (!this.storePath || !this.changed) return
    const payload: SeenFile = {
      version: AUDIT_SEEN_VERSION,
      findings: [...this.entries.values()].sort((left, right) => left.id.localeCompare(right.id)),
    }
    mkdirSync(dirname(this.storePath), { recursive: true })
    const temporary = `${this.storePath}.tmp-${process.pid}`
    try {
      writeFileSync(temporary, JSON.stringify(payload, null, 2) + "\n", "utf-8")
      renameSync(temporary, this.storePath)
    } catch (error) {
      rmSync(temporary, { force: true })
      throw error
    }
    this.changed = false
  }
}
