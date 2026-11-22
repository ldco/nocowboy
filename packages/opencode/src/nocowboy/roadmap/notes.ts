/**
 * A bounded note trail for a roadmap row (ADR-031 D5).
 *
 * `notes` was an append-only log: PM4's finished archive carried 912 KB of it in
 * a 1.6 MB file, and one active item carried 13 KB. The detailed evidence
 * already has durable homes (`remediation.failed[].detail`, the merge artifact,
 * the audit report) — `notes` only has to say what happened, most recent last.
 */

/** How much of the trail a row keeps. */
export const NOTES_LIMIT = 4000

const TRUNCATION = /^… \(earlier notes truncated: (\d+) chars dropped\)\n/

/**
 * Keep the newest `limit` characters at a line boundary, and say how much was
 * dropped. The count is cumulative and the marker survives a later append: a
 * dropped note never becomes visible again, so the record of how many were
 * dropped stays with the trail instead of restarting from zero.
 */
export function boundedNotes(text: string, limit = NOTES_LIMIT): string {
  const marker = TRUNCATION.exec(text)
  const dropped = marker ? Number(marker[1]) : 0
  const body = marker ? text.slice(marker[0].length) : text
  // Keep the marker even when the body fits: it still records real history.
  if (body.length <= limit) return marker ? text : body
  const kept = body.slice(body.length - limit)
  const boundary = kept.indexOf("\n")
  const tail = boundary >= 0 ? kept.slice(boundary + 1) : kept
  return `… (earlier notes truncated: ${dropped + (body.length - tail.length)} chars dropped)\n${tail}`
}

/** Append one line (or block) to a row's trail, keeping the trail bounded. */
export function appendNote(feature: unknown, note: string, limit = NOTES_LIMIT): void {
  if (!feature || typeof feature !== "object") return
  const row = feature as { notes?: unknown }
  const existing = typeof row.notes === "string" ? row.notes.trimEnd() : ""
  row.notes = boundedNotes(existing ? `${existing}\n${note}` : note, limit)
}
