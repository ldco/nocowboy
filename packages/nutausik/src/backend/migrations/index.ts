import type { SqlDatabase } from '../sqlite.js'

/**
 * `ALTER TABLE ... ADD COLUMN` is not idempotent: a second run fails with
 * "duplicate column name". Migrations still check first so re-running one is
 * safe, which is what "the migration is idempotent" must mean in practice.
 */
function hasColumn(db: SqlDatabase, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  return rows.some((row) => row.name === column)
}

const MIGRATIONS: Record<number, (db: SqlDatabase) => void> = {
  34: (db) => {
    // Guarded like every later ALTER: a database that has no `schema_version`
    // row but already carries these columns (pre-meta bookkeeping, a restored
    // file) is migrated from zero by `initSchema`, and an unguarded
    // `ADD COLUMN` would abort that repair with "duplicate column name".
    if (!hasColumn(db, 'tasks', 'started_model_id')) db.exec('ALTER TABLE tasks ADD COLUMN started_model_id TEXT;')
    if (!hasColumn(db, 'tasks', 'started_model_version'))
      db.exec('ALTER TABLE tasks ADD COLUMN started_model_version TEXT;')
    if (!hasColumn(db, 'tasks', 'done_model_id')) db.exec('ALTER TABLE tasks ADD COLUMN done_model_id TEXT;')
    if (!hasColumn(db, 'tasks', 'done_model_version')) db.exec('ALTER TABLE tasks ADD COLUMN done_model_version TEXT;')
    if (!hasColumn(db, 'tasks', 'model_mismatch')) {
      db.exec('ALTER TABLE tasks ADD COLUMN model_mismatch INTEGER NOT NULL DEFAULT 0;')
    }
  },
  35: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS specs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL CHECK(type IN ('ARCH','API','DATA','INT','PROC','UI','AI','SEC','OPS')),
        title TEXT NOT NULL,
        content_ref TEXT,
        version TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','deprecated')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS task_specs (
        task_slug TEXT NOT NULL REFERENCES tasks(slug) ON DELETE CASCADE,
        spec_slug TEXT NOT NULL REFERENCES specs(slug) ON DELETE CASCADE,
        relation TEXT NOT NULL DEFAULT 'implements' CHECK(relation IN ('implements','constrained_by')),
        created_at TEXT NOT NULL,
        PRIMARY KEY (task_slug, spec_slug, relation)
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS fts_specs USING fts5(slug, title, content_ref, content='specs', content_rowid='id');
      CREATE TRIGGER IF NOT EXISTS specs_ai AFTER INSERT ON specs BEGIN
        INSERT INTO fts_specs(rowid, slug, title, content_ref) VALUES (new.id, new.slug, new.title, new.content_ref);
      END;
      CREATE TRIGGER IF NOT EXISTS specs_ad AFTER DELETE ON specs BEGIN
        INSERT INTO fts_specs(fts_specs, rowid, slug, title, content_ref) VALUES ('delete', old.id, old.slug, old.title, old.content_ref);
      END;
      CREATE TRIGGER IF NOT EXISTS specs_au AFTER UPDATE ON specs BEGIN
        INSERT INTO fts_specs(fts_specs, rowid, slug, title, content_ref) VALUES ('delete', old.id, old.slug, old.title, old.content_ref);
        INSERT INTO fts_specs(rowid, slug, title, content_ref) VALUES (new.id, new.slug, new.title, new.content_ref);
      END;
    `)
  },
  36: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS adapts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        tz_ref TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','signed','superseded')),
        parent_adapt TEXT REFERENCES adapts(slug) ON DELETE SET NULL,
        delta_n INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS adapt_interpretations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        adapt_slug TEXT NOT NULL REFERENCES adapts(slug) ON DELETE CASCADE,
        tz_ref TEXT NOT NULL,
        citation TEXT NOT NULL,
        engineering_interpretation TEXT NOT NULL,
        term_mapping TEXT,
        scenarios TEXT,
        scope_in TEXT NOT NULL,
        scope_out TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS adapt_findings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        adapt_slug TEXT NOT NULL REFERENCES adapts(slug) ON DELETE CASCADE,
        category TEXT NOT NULL CHECK(category IN ('contradiction','gap','hidden-assumption','feasibility','regulatory','terminology','scope')),
        description TEXT NOT NULL,
        tz_ref TEXT,
        resolution TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS adapt_signatures (
        adapt_slug TEXT NOT NULL REFERENCES adapts(slug) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK(role IN ('client','architect')),
        signed_by TEXT NOT NULL,
        signed_at TEXT NOT NULL,
        key_fingerprint TEXT,
        signature TEXT,
        PRIMARY KEY (adapt_slug, role)
      );
      CREATE TABLE IF NOT EXISTS adapt_links (
        adapt_slug TEXT NOT NULL REFERENCES adapts(slug) ON DELETE CASCADE,
        target_type TEXT NOT NULL CHECK(target_type IN ('task','spec')),
        target_slug TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (adapt_slug, target_type, target_slug)
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS fts_adapts USING fts5(slug, title, tz_ref, content='adapts', content_rowid='id');
      CREATE TRIGGER IF NOT EXISTS adapts_ai AFTER INSERT ON adapts BEGIN
        INSERT INTO fts_adapts(rowid, slug, title, tz_ref) VALUES (new.id, new.slug, new.title, new.tz_ref);
      END;
      CREATE TRIGGER IF NOT EXISTS adapts_ad AFTER DELETE ON adapts BEGIN
        INSERT INTO fts_adapts(fts_adapts, rowid, slug, title, tz_ref) VALUES ('delete', old.id, old.slug, old.title, old.tz_ref);
      END;
      CREATE TRIGGER IF NOT EXISTS adapts_au AFTER UPDATE ON adapts BEGIN
        INSERT INTO fts_adapts(fts_adapts, rowid, slug, title, tz_ref) VALUES ('delete', old.id, old.slug, old.title, old.tz_ref);
        INSERT INTO fts_adapts(rowid, slug, title, tz_ref) VALUES (new.id, new.slug, new.title, new.tz_ref);
      END;
    `)
  },
  37: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS snippets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        hash TEXT NOT NULL UNIQUE,
        language TEXT NOT NULL,
        code TEXT NOT NULL,
        source_file TEXT,
        source_lines TEXT,
        taxonomy_kind TEXT,
        fts_rank REAL,
        created_at TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS fts_snippets USING fts5(code, source_file, taxonomy_kind, content='snippets', content_rowid='id');
      CREATE TRIGGER IF NOT EXISTS snippets_ai AFTER INSERT ON snippets BEGIN
        INSERT INTO fts_snippets(rowid, code, source_file, taxonomy_kind) VALUES (new.id, new.code, new.source_file, new.taxonomy_kind);
      END;
      CREATE TRIGGER IF NOT EXISTS snippets_ad AFTER DELETE ON snippets BEGIN
        INSERT INTO fts_snippets(fts_snippets, rowid, code, source_file, taxonomy_kind) VALUES ('delete', old.id, old.code, old.source_file, old.taxonomy_kind);
      END;
      CREATE TRIGGER IF NOT EXISTS snippets_au AFTER UPDATE ON snippets BEGIN
        INSERT INTO fts_snippets(fts_snippets, rowid, code, source_file, taxonomy_kind) VALUES ('delete', old.id, old.code, old.source_file, old.taxonomy_kind);
        INSERT INTO fts_snippets(rowid, code, source_file, taxonomy_kind) VALUES (new.id, new.code, new.source_file, new.taxonomy_kind);
      END;
    `)
  },
  39: (db) => {
    // Roadmap ↔ NUTAUSIK link. Existing rows keep every column they had; the
    // default makes them `internal` and leaves `feature_id` NULL, so the
    // migration is data-preserving and never retro-links a task to a feature.
    if (!hasColumn(db, 'tasks', 'feature_id')) {
      db.exec('ALTER TABLE tasks ADD COLUMN feature_id TEXT;')
    }
    if (!hasColumn(db, 'tasks', 'kind')) {
      db.exec(`ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'internal'
        CHECK(kind IN ('product','internal','research'));`)
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_feature_id ON tasks(feature_id);')
  },
  38: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS escalations (
        id TEXT PRIMARY KEY,
        severity TEXT NOT NULL CHECK(severity IN ('P0','P1','P2')),
        source_agent TEXT NOT NULL,
        source_task_id TEXT,
        reason TEXT NOT NULL,
        target TEXT NOT NULL,
        channel TEXT NOT NULL CHECK(channel IN ('human','review','backlog')),
        blocking INTEGER NOT NULL DEFAULT 0 CHECK(blocking IN (0,1)),
        created_at TEXT NOT NULL,
        ack INTEGER NOT NULL DEFAULT 0 CHECK(ack IN (0,1)),
        acked_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_escalations_open ON escalations(ack, severity, created_at);
    `)
  },
  40: (db) => {
    // ADR-015: an escalation closes with evidence (`resolution` + `resolved_at`)
    // and a repeated identical blocker is deduplicated by `dedup_key`.
    if (!hasColumn(db, 'escalations', 'resolution')) db.exec('ALTER TABLE escalations ADD COLUMN resolution TEXT;')
    if (!hasColumn(db, 'escalations', 'resolved_at')) db.exec('ALTER TABLE escalations ADD COLUMN resolved_at TEXT;')
    if (!hasColumn(db, 'escalations', 'dedup_key')) db.exec('ALTER TABLE escalations ADD COLUMN dedup_key TEXT;')
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_escalations_dedup ON escalations(dedup_key) WHERE dedup_key IS NOT NULL;')
  },
  41: (db) => {
    // An escalation names the repository it belongs to. Nullable: rows written
    // before this column read back unchanged and render without a marker.
    if (!hasColumn(db, 'escalations', 'project_root')) {
      db.exec('ALTER TABLE escalations ADD COLUMN project_root TEXT;')
    }
  },
}

export function runMigrations(db: SqlDatabase, fromVersion: number, toVersion: number): void {
  for (let v = fromVersion + 1; v <= toVersion; v++) {
    const fn = MIGRATIONS[v]
    if (fn) {
      db.transaction(() => fn(db))()
    }
  }
}
