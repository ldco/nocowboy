import type { SqlDatabase } from './sqlite.js'
import { ALL_DDL_SQL, POST_MIGRATION_INDEXES, SCHEMA_VERSION } from './schema.js'
import { runMigrations } from './migrations/index.js'

/** True when `table` already carries `column` — the guard every ALTER and every migrated-column index needs. */
export function hasColumn(db: SqlDatabase, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  return rows.some((row) => row.name === column)
}

function userTableCount(db: SqlDatabase): number {
  const row = db
    .prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .get() as { n: number }
  return row.n
}

/**
 * Create the indexes that live on migrated columns.
 *
 * Each statement is skipped while its column is absent. `ALL_DDL_SQL` only
 * creates missing tables, so a database whose recorded version is ahead of its
 * real columns (an interrupted migration, a copied or hand-restored file) got
 * `no such column: dedup_key` from this step and lost EVERY tool call with it.
 * A skipped index is recoverable; a dead server is not.
 */
export function applyPostMigrationIndexes(db: SqlDatabase): void {
  for (const index of POST_MIGRATION_INDEXES) {
    if (!hasColumn(db, index.table, index.column)) continue
    db.exec(index.sql)
  }
}

export function initSchema(db: SqlDatabase): void {
  // Whether the file already held a schema decides how a missing version row is
  // read: no tables means a genuinely new database (stamp the current version,
  // nothing to migrate); tables mean a database older than the version
  // bookkeeping, which must be MIGRATED. Stamping it instead skipped every
  // migration and then failed the post-migration indexes forever — the
  // self-inflicted brick this function used to walk into.
  const existingSchema = userTableCount(db) > 0
  db.exec(ALL_DDL_SQL)

  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined
  if (!row) {
    if (existingSchema) runMigrations(db, 0, SCHEMA_VERSION)
    db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION))
  } else {
    const currentVersion = parseInt(row.value, 10)
    if (!Number.isFinite(currentVersion)) {
      // A corrupted counter must not be trusted in either direction: every
      // migration is idempotent, so repairing from zero is safe and leaves the
      // stored version truthful again.
      runMigrations(db, 0, SCHEMA_VERSION)
      db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION))
    } else if (currentVersion < SCHEMA_VERSION) {
      runMigrations(db, currentVersion, SCHEMA_VERSION)
      db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION))
    }
  }
  applyPostMigrationIndexes(db)
}

/**
 * Open-time entry point. It is the same pipeline as `initSchema`: a genuinely
 * new database has no `schema_version` row, so nothing is migrated and the
 * current version is stamped; an existing database is migrated from its stored
 * version. Re-"freshening" an existing database (DDL + INSERT OR IGNORE) left
 * the old tables untouched, stamped the new version, and then failed every tool
 * call with `no such column: feature_id`.
 */
export function initFreshSchema(db: SqlDatabase): void {
  initSchema(db)
}
