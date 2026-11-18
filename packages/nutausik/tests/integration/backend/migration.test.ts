import { describe, it, expect } from 'vitest'
import Database from 'better-sqlite3'
import { initFreshSchema, initSchema } from '../../../src/backend/init.js'
import { ALL_DDL_SQL, POST_MIGRATION_INDEXES, SCHEMA_VERSION } from '../../../src/backend/schema.js'
import { runMigrations } from '../../../src/backend/migrations/index.js'

function createDb(): Database.Database {
  const db = new Database(':memory:')
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  return db
}

function getSchemaVersion(db: Database.Database): number {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined
  return row ? parseInt(row.value, 10) : 0
}

function listTables(db: Database.Database): string[] {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') ORDER BY name").all() as { name: string }[]
  return rows.map(r => r.name)
}

function listIndexes(db: Database.Database): string[] {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name").all() as { name: string }[]
  return rows.map(r => r.name)
}

/** The pre-v40 escalations table: the lifecycle columns do not exist yet. */
function createLegacyEscalations(db: Database.Database): void {
  db.exec('DROP TABLE IF EXISTS escalations;')
  db.exec(`CREATE TABLE escalations (
    id TEXT PRIMARY KEY,
    severity TEXT NOT NULL,
    source_agent TEXT NOT NULL,
    source_task_id TEXT,
    reason TEXT NOT NULL,
    target TEXT NOT NULL,
    channel TEXT NOT NULL,
    blocking INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    ack INTEGER NOT NULL DEFAULT 0,
    acked_at TEXT
  );`)
}

function listColumns(db: Database.Database, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info('${table}')`).all() as { name: string }[]
  return rows.map(r => r.name)
}

describe('initFreshSchema', () => {
  it('AC-1.16: creates the current schema version', () => {
    const db = createDb()
    initFreshSchema(db)
    expect(getSchemaVersion(db)).toBe(SCHEMA_VERSION)
    db.close()
  })

  it('creates all core tables', () => {
    const db = createDb()
    initFreshSchema(db)
    const tables = listTables(db)
    expect(tables).toContain('tasks')
    expect(tables).toContain('sessions')
    expect(tables).toContain('epics')
    expect(tables).toContain('stories')
    expect(tables).toContain('memory')
    expect(tables).toContain('events')
    expect(tables).toContain('decisions')
    expect(tables).toContain('roles')
    expect(tables).toContain('meta')
    expect(tables).toContain('task_logs')
    expect(tables).toContain('verification_runs')
    db.close()
  })

  it('creates migration-added tables', () => {
    const db = createDb()
    initFreshSchema(db)
    const tables = listTables(db)
    expect(tables).toContain('specs')
    expect(tables).toContain('task_specs')
    expect(tables).toContain('adapts')
    expect(tables).toContain('adapt_interpretations')
    expect(tables).toContain('snippets')
    expect(tables).toContain('escalations')
    db.close()
  })

  it('is idempotent (can be called multiple times)', () => {
    const db = createDb()
    initFreshSchema(db)
    initFreshSchema(db)
    initFreshSchema(db)
    expect(getSchemaVersion(db)).toBe(SCHEMA_VERSION)
    const tables = listTables(db)
    expect(tables.length).toBeGreaterThan(20)
    db.close()
  })
})

describe('initSchema (with migrations)', () => {
  it('sets the current version on fresh DB', () => {
    const db = createDb()
    initSchema(db)
    expect(getSchemaVersion(db)).toBe(SCHEMA_VERSION)
    db.close()
  })

  it('migrates from old version to current', () => {
    const db = createDb()
    // Set up base schema and old version
    initFreshSchema(db)
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run('34')
    // Re-init should trigger migration 34→current
    initSchema(db)
    expect(getSchemaVersion(db)).toBe(SCHEMA_VERSION)
    db.close()
  })

  it('migration v34→current adds all migration tables and columns', () => {
    const db = createDb()
    initFreshSchema(db)
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run('34')
    runMigrations(db, 34, 38)
    // Verify migration 34 columns exist
    const taskCols = listColumns(db, 'tasks')
    expect(taskCols).toContain('started_model_id')
    expect(taskCols).toContain('model_mismatch')
    // Verify migration 35-37 tables exist
    const tables = listTables(db)
    expect(tables).toContain('specs')
    expect(tables).toContain('adapts')
    expect(tables).toContain('snippets')
    expect(tables).toContain('escalations')
    db.close()
  })

  it('migration v35 creates specs table', () => {
    const db = createDb()
    initFreshSchema(db)
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run('34')
    runMigrations(db, 34, 35)
    const tables = listTables(db)
    expect(tables).toContain('specs')
    expect(tables).toContain('task_specs')
    db.close()
  })

  it('migration v36 creates adapts tables', () => {
    const db = createDb()
    initFreshSchema(db)
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run('35')
    runMigrations(db, 35, 36)
    const tables = listTables(db)
    expect(tables).toContain('adapts')
    expect(tables).toContain('adapt_interpretations')
    expect(tables).toContain('adapt_findings')
    expect(tables).toContain('adapt_signatures')
    expect(tables).toContain('adapt_links')
    db.close()
  })

  it('migration v38 creates escalations table', () => {
    const db = createDb()
    initFreshSchema(db)
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run('37')
    runMigrations(db, 37, 38)
    const tables = listTables(db)
    expect(tables).toContain('escalations')
    db.close()
  })

  // Regression: the dedup index lives in POST_MIGRATION_SQL, not in the base
  // DDL. A pre-v40 database has no `dedup_key` when ALL_DDL_SQL runs, so an
  // index there fails with "no such column: dedup_key" and takes EVERY tool
  // call down with it (the same class as the old `no such column: feature_id`).
  it('initSchema migrates a pre-v40 database that lacks dedup_key without failing', () => {
    const db = createDb()
    initFreshSchema(db)
    db.exec('DROP TABLE escalations;')
    db.exec(`CREATE TABLE escalations (
      id TEXT PRIMARY KEY,
      severity TEXT NOT NULL,
      source_agent TEXT NOT NULL,
      source_task_id TEXT,
      reason TEXT NOT NULL,
      target TEXT NOT NULL,
      channel TEXT NOT NULL,
      blocking INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      ack INTEGER NOT NULL DEFAULT 0,
      acked_at TEXT
    );`)
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run('39')
    // The full open-time pipeline, not a direct runMigrations call.
    expect(() => initFreshSchema(db)).not.toThrow()
    const columns = (db.prepare('PRAGMA table_info(escalations)').all() as Array<{ name: string }>).map((c) => c.name)
    expect(columns).toContain('dedup_key')
    db.close()
  })

  // The stale-build incident of 2026-11-12: an MCP server whose compiled DDL
  // still carried `idx_escalations_dedup` inside ALL_DDL_SQL answered every
  // endpoint with `no such column: dedup_key` on any pre-v40 database. The
  // index must never come back into the base DDL — this assertion is the guard.
  it('keeps migrated-column indexes out of the base DDL', () => {
    // `CREATE TABLE escalations` legitimately names its own new columns; what
    // must never appear in the base DDL is an INDEX over a migrated one, because
    // that statement runs before the migrations on an existing database.
    expect(POST_MIGRATION_INDEXES.length).toBeGreaterThan(0)
    const ddlIndexes = ALL_DDL_SQL.match(/CREATE\s+(?:UNIQUE\s+)?INDEX[^;]*;/gi) ?? []
    // Control: the extractor must actually find the base-DDL indexes, otherwise
    // the loop below would pass on an empty list.
    expect(ddlIndexes.length).toBeGreaterThan(0)
    for (const index of POST_MIGRATION_INDEXES) {
      for (const statement of ddlIndexes) {
        expect(statement.toLowerCase()).not.toContain(index.column.toLowerCase())
      }
    }
  })

  // A version ahead of the real columns happens: an interrupted migration, a
  // copied file, a hand-restored backup. The open must degrade (index skipped)
  // instead of taking every tool call down with it.
  it('opens a database stamped current that still lacks dedup_key, skipping only the index', () => {
    const db = createDb()
    initFreshSchema(db)
    db.exec('DROP INDEX IF EXISTS idx_escalations_dedup;')
    createLegacyEscalations(db)
    expect(getSchemaVersion(db)).toBe(SCHEMA_VERSION)

    expect(() => initFreshSchema(db)).not.toThrow()
    expect(listIndexes(db)).not.toContain('idx_escalations_dedup')

    // The repair still lands: once the column exists, the next open builds it.
    db.exec('ALTER TABLE escalations ADD COLUMN dedup_key TEXT;')
    initFreshSchema(db)
    expect(listIndexes(db)).toContain('idx_escalations_dedup')
    db.close()
  })

  // A v40 database has escalations without `project_root`. The migration adds
  // the column and leaves every existing row readable, unmarked.
  it('adds project_root to a v40 escalations table without losing rows', () => {
    const db = createDb()
    initFreshSchema(db)
    createLegacyEscalations(db)
    db.exec("UPDATE meta SET value = '40' WHERE key = 'schema_version';")
    db.prepare(
      `INSERT INTO escalations (id, severity, source_agent, reason, target, channel, blocking, created_at, ack)
       VALUES ('old', 'P1', 'worker', 'filed before projects were recorded', 'reviewer', 'review', 0, '2026-11-01T00:00:00Z', 0)`,
    ).run()
    expect(listColumns(db, 'escalations')).not.toContain('project_root')

    initFreshSchema(db)
    expect(listColumns(db, 'escalations')).toContain('project_root')
    const row = db.prepare('SELECT reason, project_root FROM escalations WHERE id = ?').get('old') as {
      reason: string
      project_root: string | null
    }
    expect(row.reason).toBe('filed before projects were recorded')
    expect(row.project_root).toBeNull()
    db.close()
  })

  // A database older than the version bookkeeping has tables and no
  // `schema_version` row. Stamping it would skip every migration and then fail
  // the post-migration indexes forever — a permanent self-inflicted brick.
  it('migrates a database with tables but no schema_version row instead of stamping it', () => {
    const db = createDb()
    initFreshSchema(db)
    db.exec("DELETE FROM meta WHERE key = 'schema_version';")
    db.exec('DROP INDEX IF EXISTS idx_escalations_dedup;')
    createLegacyEscalations(db)
    expect(getSchemaVersion(db)).toBe(0)

    expect(() => initFreshSchema(db)).not.toThrow()
    expect(getSchemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(listColumns(db, 'escalations')).toContain('resolution')
    expect(listColumns(db, 'escalations')).toContain('dedup_key')
    expect(listIndexes(db)).toContain('idx_escalations_dedup')
    db.close()
  })

  // The repair path runs the chain from zero, so every step must be idempotent.
  it('runs the whole migration chain twice without failing', () => {
    const db = createDb()
    initFreshSchema(db)
    expect(() => runMigrations(db, 0, SCHEMA_VERSION)).not.toThrow()
    expect(() => runMigrations(db, 0, SCHEMA_VERSION)).not.toThrow()
    db.close()
  })

  it('migration v40 adds the escalation lifecycle columns', () => {
    const db = createDb()
    initFreshSchema(db)
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run('39')
    // Rebuild the pre-v40 shape: the columns do not exist before the migration.
    db.exec('DROP TABLE escalations;')
    db.exec(`CREATE TABLE escalations (
      id TEXT PRIMARY KEY,
      severity TEXT NOT NULL,
      source_agent TEXT NOT NULL,
      source_task_id TEXT,
      reason TEXT NOT NULL,
      target TEXT NOT NULL,
      channel TEXT NOT NULL,
      blocking INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      ack INTEGER NOT NULL DEFAULT 0,
      acked_at TEXT
    );`)
    runMigrations(db, 39, 40)
    const columns = (db.prepare('PRAGMA table_info(escalations)').all() as Array<{ name: string }>).map((c) => c.name)
    expect(columns).toContain('resolution')
    expect(columns).toContain('resolved_at')
    expect(columns).toContain('dedup_key')
    db.close()
  })

  it('migration v37 creates snippets table', () => {
    const db = createDb()
    initFreshSchema(db)
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run('36')
    runMigrations(db, 36, 37)
    const tables = listTables(db)
    expect(tables).toContain('snippets')
    expect(tables).toContain('escalations')
    db.close()
  })

  it('full migration pipeline v34→v38 produces correct schema', () => {
    const db = createDb()
    initFreshSchema(db)
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run('34')
    runMigrations(db, 34, 38)
    const tables = listTables(db)
    expect(tables).toContain('specs')
    expect(tables).toContain('adapts')
    expect(tables).toContain('snippets')
    const taskCols = listColumns(db, 'tasks')
    expect(taskCols).toContain('started_model_id')
    expect(taskCols).toContain('done_model_version')
    db.close()
  })
})

describe('pre-v39 database opened by the current code', () => {
  /**
   * An existing project database created by schema v37: its `tasks` table has
   * neither `feature_id` nor `kind`, and `meta.schema_version` says 37. This is
   * the exact shape that used to break every MCP/CLI call with
   * `no such column: feature_id`.
   */
  function v37Db(): Database.Database {
    const db = createDb()
    initFreshSchema(db)
    db.exec('DROP INDEX IF EXISTS idx_tasks_feature_id;')
    db.exec('ALTER TABLE tasks DROP COLUMN feature_id;')
    db.exec('ALTER TABLE tasks DROP COLUMN kind;')
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run('37')
    return db
  }

  it('initSchema migrates the existing tasks table instead of re-creating it', () => {
    const db = v37Db()
    expect(listColumns(db, 'tasks')).not.toContain('feature_id')
    initSchema(db)
    expect(getSchemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(listColumns(db, 'tasks')).toContain('feature_id')
    expect(listColumns(db, 'tasks')).toContain('kind')
    expect(() => db.prepare('SELECT feature_id, kind FROM tasks').all()).not.toThrow()
    db.close()
  })

  it('initFreshSchema delegates to initSchema for an existing database', () => {
    const db = v37Db()
    initFreshSchema(db)
    expect(getSchemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(() => db.prepare('SELECT feature_id, kind FROM tasks').all()).not.toThrow()
    db.close()
  })
})

describe('DDL consistency — fresh vs migrated', () => {
  it('migrated schema has same tables as fresh schema', () => {
    // Fresh schema
    const fresh = createDb()
    initFreshSchema(fresh)
    const freshTables = new Set(listTables(fresh))
    fresh.close()

    // Migrated schema (start from base, add migrations 34→38)
    const migrated = createDb()
    initFreshSchema(migrated)
    migrated.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run('34')
    runMigrations(migrated, 34, 38)
    const migratedTables = new Set(listTables(migrated))
    migrated.close()

    // Fresh has all tables that migrated has (and vice versa)
    const missingInMigrated = [...freshTables].filter(t => !migratedTables.has(t) && !t.startsWith('sqlite_') && !t.startsWith('fts5_'))
    const extraInMigrated = [...migratedTables].filter(t => !freshTables.has(t) && !t.startsWith('sqlite_') && !t.startsWith('fts5_'))

    expect(missingInMigrated).toEqual([])
    expect(extraInMigrated).toEqual([])
  })

  it('fresh schema and migrated schema have same columns per table', () => {
    const fresh = createDb()
    initFreshSchema(fresh)
    const tables = listTables(fresh).filter(t => !t.startsWith('sqlite_') && !t.startsWith('fts5_') && !t.startsWith('fts_'))

    const migrated = createDb()
    initFreshSchema(migrated)
    migrated.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run('34')
    runMigrations(migrated, 34, 38)

    for (const table of tables) {
      const freshCols = listColumns(fresh, table)
      const migratedCols = listColumns(migrated, table)
      expect(migratedCols).toEqual(freshCols)
    }

    fresh.close()
    migrated.close()
  })
})
