import type { SQLiteBackend } from '../backend/database.js'
import * as crud from '../backend/crud.js'
import { ServiceError } from '../utils/helpers.js'
import { escalationOpen } from './escalation.js'

interface HandoffData {
  session_id: string
  task_slug?: string
  summary: string
  last_message?: string
  state: Record<string, string>
  created_at: string
}

/**
 * handoff_save — saves handoff data for the next session.
 */
export function handoffSave(be: SQLiteBackend, data: HandoffData): string {
  if (!data.session_id) throw new ServiceError('session_id is required')
  if (!data.summary) throw new ServiceError('summary is required')

  // Store handoff in meta table (slug = "handoff:{session_id}")
  const slug = `handoff:${data.session_id}`
  const content = JSON.stringify({
    ...data,
    state: data.state ?? {},
    created_at: new Date().toISOString(),
  })

  // Upsert: try to update existing, or create new
  const existing = crud.metaGet(be, slug)
  if (existing) {
    crud.metaSet(be, slug, content)
  } else {
    crud.metaSet(be, slug, content)
  }

  return `Handoff saved for session '${data.session_id}'.`
}

/**
 * Attach the project's open escalations to the handoff payload. The handoff is
 * the one artifact the next session reads, so an unresolved blocker must travel
 * with it; composing at load time keeps the list fresh instead of freezing the
 * snapshot taken at save time.
 */
function withOpenEscalations(be: SQLiteBackend, content: string | undefined, empty: string): string {
  const escalations = escalationOpen(be)
  if (!content) {
    if (escalations.length === 0) return empty
    return JSON.stringify({ escalations }, null, 2)
  }

  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(content) as Record<string, unknown>
  } catch {
    // A handoff written by an older version may not be JSON. Keep the text and
    // still surface the escalations rather than losing either.
    return JSON.stringify({ handoff: content, escalations }, null, 2)
  }
  return JSON.stringify({ ...parsed, escalations, open_escalations: escalations.length }, null, 2)
}

/**
 * handoff_load — loads handoff data for a session, including open escalations.
 */
export function handoffLoad(be: SQLiteBackend, sessionID?: string): string {
  // If sessionID is given, load specific handoff
  if (sessionID) {
    const slug = `handoff:${sessionID}`
    return withOpenEscalations(be, crud.metaGet(be, slug), `No handoff found for session '${sessionID}'.`)
  }

  // Otherwise, find the most recent handoff
  const rows = be.db.prepare("SELECT key, value FROM meta WHERE key LIKE 'handoff:%' ORDER BY rowid DESC LIMIT 1").all() as { key: string; value: string }[]
  return withOpenEscalations(be, rows[0]?.value, 'No handoff data found.')
}
