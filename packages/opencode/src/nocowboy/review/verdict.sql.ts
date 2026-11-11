/**
 * Review verdicts live in the same SQLite database as tasks and events
 * (`~/.local/share/nocowboy/storage/nocowboy.db`).
 *
 * Why the database and not a JSON file: `.nocowboy/` is gitignored, so a status
 * file was local, invisible in diffs and invisible to any other checkout — a
 * second source of truth next to the one the product already owns. The verdict
 * is one row per feature, appended history kept in `review_verdict_event`.
 */
export const REVIEW_VERDICT_TABLE_CREATE = `
CREATE TABLE IF NOT EXISTS review_verdict (
  feature TEXT NOT NULL PRIMARY KEY,
  verdict TEXT NOT NULL,
  findings TEXT,
  reviewer TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS review_verdict_event (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  feature TEXT NOT NULL,
  verdict TEXT NOT NULL,
  findings TEXT,
  reviewer TEXT,
  at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS review_verdict_event_feature_idx
  ON review_verdict_event(feature, at);
`
