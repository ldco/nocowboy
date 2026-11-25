import { normalizeStatus } from "@/nocowboy/roadmap/status"
import { remediationOf } from "@/nocowboy/roadmap/remediation"
import { depsOf, type RoadmapRow } from "./summary"

/** One feature reduced to the scheduling facts a run reads. */
function roadmapRow(f: unknown): RoadmapRow | undefined {
  if (!f || typeof f !== "object") return undefined
  const id = (f as { id?: unknown }).id
  if (typeof id !== "string") return undefined
  const record = remediationOf(f) as
    | ({ escalation_pending?: unknown; escalated_at?: unknown } & Record<string, unknown>)
    | undefined
  const audit = (f as { review?: { audit?: unknown } }).review?.audit
  const note = (f as { notes?: unknown }).notes
  return {
    id,
    status: normalizeStatus((f as { status?: unknown }).status),
    deps: depsOf(f),
    audited: (f as { review?: { audit?: { ok?: unknown } } }).review?.audit?.ok === true,
    escalated: record?.escalation_pending !== undefined || typeof record?.escalated_at === "string",
    // `executable: false` marks a registry/epic or a decision ticket: it owns no
    // code, so a run must not provision a worktree for it. Absent = executable.
    executable: (f as { executable?: unknown }).executable !== false,
    auditFailed: !!audit && typeof audit === "object" && (audit as { ok?: unknown }).ok !== true,
    ...(typeof note === "string" && note.trim().length > 0 ? { note } : {}),
  }
}

/** Every feature that carries an id, in roadmap order. */
export function rowsOf(features: unknown[]): RoadmapRow[] {
  return features.flatMap((f) => {
    const row = roadmapRow(f)
    return row ? [row] : []
  })
}
