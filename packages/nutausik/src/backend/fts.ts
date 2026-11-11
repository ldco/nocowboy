import type { SQLiteBackend } from './database.js'

export interface FtsResult {
  rank: number
  table: string
  slug?: string
  title?: string
  content?: string
}

/**
 * Turn a user query into an FTS5 MATCH expression.
 *
 * FTS5 parses the MATCH string itself, and a bare `-` is a separator, not a term
 * character: `terminal-guard` is read as `terminal` followed by `- guard`, so
 * SQLite fails with `no such column: guard` (the token after the minus is taken
 * for a column filter). Every whitespace token is therefore wrapped in double
 * quotes, which makes FTS5 treat it as a literal phrase token; the implicit AND
 * between tokens is preserved. Embedded quotes are doubled per FTS5's own
 * quoting rule so the expression stays valid even if the sanitiser ever lets one
 * through.
 *
 * Returns an empty string when the query holds no token, so callers can keep
 * the "no query, no results" contract without touching the database.
 */
export function toFtsQuery(query: string): string {
  return query
    .replace(/[^\w\s-]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => `"${token.replace(/"/g, '""')}"`)
    .join(' ')
}

export function ftsSearch(be: SQLiteBackend, query: string, limit = 10): FtsResult[] {
  const sanitized = toFtsQuery(query)
  if (!sanitized) return []

  const results: FtsResult[] = []

  const taskRows = be.db.prepare(
    `SELECT rank, slug, title, goal FROM fts_tasks WHERE fts_tasks MATCH ? ORDER BY rank LIMIT ?`
  ).all(sanitized, limit) as { rank: number; slug: string; title: string; goal: string | null }[]
  for (const r of taskRows) {
    results.push({ rank: r.rank, table: 'tasks', slug: r.slug, title: r.title, content: r.goal ?? undefined })
  }

  const memRows = be.db.prepare(
    `SELECT rank, title, content FROM fts_memory WHERE fts_memory MATCH ? ORDER BY rank LIMIT ?`
  ).all(sanitized, limit) as { rank: number; title: string; content: string }[]
  for (const r of memRows) {
    results.push({ rank: r.rank, table: 'memory', title: r.title, content: r.content })
  }

  const decRows = be.db.prepare(
    `SELECT rank, decision, rationale FROM fts_decisions WHERE fts_decisions MATCH ? ORDER BY rank LIMIT ?`
  ).all(sanitized, limit) as { rank: number; decision: string; rationale: string | null }[]
  for (const r of decRows) {
    results.push({ rank: r.rank, table: 'decisions', title: r.decision, content: r.rationale ?? undefined })
  }

  return results.sort((a, b) => a.rank - b.rank).slice(0, limit)
}
