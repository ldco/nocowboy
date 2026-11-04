import { statSync } from "fs"
import type { Database as BunDatabase } from "bun:sqlite"

export type RowStat = {
  count: number
  bytes: number
}

/**
 * Dev-DB retention. The amplifier of the 2026-11-04 daemon incident was a
 * 2.66 GB `nocowboy-dev.db`; every daemon request touched its WAL. Pruning old
 * messages/parts and VACUUMing keeps the file (and the read cost) bounded
 * without deleting the database.
 */
export namespace Retention {
  export type Plan = {
    cutoff: number
    messages: RowStat
    parts: RowStat
    sessionMessages: RowStat
    /** Current bytes of db + -wal. */
    beforeBytes: number
    /** beforeBytes minus the payload bytes the prune would remove (estimate). */
    afterBytes: number
  }

  export type PruneResult = {
    messages: number
    parts: number
    sessionMessages: number
  }

  type Db = Pick<BunDatabase, "query" | "run" | "transaction">

  function count(db: Db, sql: string, ...params: (string | number | bigint | boolean | null)[]): RowStat {
    try {
      const row = db.query(sql).get(...params) as { count?: number; bytes?: number } | null
      return { count: Number(row?.count ?? 0), bytes: Number(row?.bytes ?? 0) }
    } catch {
      // A very old DB may lack a table; pruning what exists is still useful.
      return { count: 0, bytes: 0 }
    }
  }

  /** Bytes on disk, including the WAL that holds recent writes. */
  export function fileBytes(file: string): number {
    const main = statSync(file, { throwIfNoEntry: false })?.size ?? 0
    const wal = statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0
    return Number(main) + Number(wal)
  }

  /** What a prune with `cutoff` would remove. Pure read; safe for --dry-run. */
  export function plan(db: Db, cutoff: number, file?: string): Plan {
    const messages = count(db, "SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(data)), 0) AS bytes FROM message WHERE time_created < ?", cutoff)
    const parts = count(
      db,
      "SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(data)), 0) AS bytes FROM part WHERE message_id IN (SELECT id FROM message WHERE time_created < ?)",
      cutoff,
    )
    const sessionMessages = count(
      db,
      "SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(data)), 0) AS bytes FROM session_message WHERE time_created < ?",
      cutoff,
    )
    const beforeBytes = file ? fileBytes(file) : 0
    const reclaimable = messages.bytes + parts.bytes + sessionMessages.bytes
    return {
      cutoff,
      messages,
      parts,
      sessionMessages,
      beforeBytes,
      afterBytes: Math.max(0, beforeBytes - reclaimable),
    }
  }

  /** Delete rows older than `cutoff`. Callers must VACUUM afterwards. */
  export function prune(db: Db, cutoff: number): PruneResult {
    const work = db.transaction((limit: number) => {
      // Delete parts first so the cascade is irrelevant (and works even when
      // foreign_keys is off for this connection).
      let parts = 0
      try {
        parts = Number(db.query("DELETE FROM part WHERE message_id IN (SELECT id FROM message WHERE time_created < ?)").run(limit).changes)
      } catch {
        parts = 0
      }
      const messages = Number(db.query("DELETE FROM message WHERE time_created < ?").run(limit).changes)
      let sessionMessages = 0
      try {
        sessionMessages = Number(db.query("DELETE FROM session_message WHERE time_created < ?").run(limit).changes)
      } catch {
        sessionMessages = 0
      }
      return { messages, parts, sessionMessages }
    })
    return work(cutoff)
  }

  /** Reclaim the freed pages and truncate the WAL. */
  export function vacuum(db: Db): void {
    db.run("VACUUM")
    try {
      db.run("PRAGMA wal_checkpoint(TRUNCATE)")
    } catch {
      // Non-WAL databases have nothing to checkpoint.
    }
  }

  export function cutoffFromDays(days: number, now = Date.now()): number {
    return now - days * 24 * 60 * 60 * 1000
  }
}
