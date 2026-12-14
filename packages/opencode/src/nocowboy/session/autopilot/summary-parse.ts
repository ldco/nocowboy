import { isKnownStatus } from "@/nocowboy/roadmap/status"
import { EMPTY_ROADMAP, TERMINAL_STATUSES, type RoadmapRow, type RoadmapSummary } from "./summary"
import { rowsOf } from "./summary-rows"
import { remediationsOf } from "./summary-remediation"
import { blockedUnmetOf, dependenciesOf, rawByIdOf, statusNotesOf, unblockOf, unverifiableOf } from "./summary-graph"

/**
 * Reduce a parsed roadmap to its summary. A roadmap is "complete" for an
 * autopilot run once there are features and none are actionable — every item
 * is terminal, so there is nothing left to run.
 */
export function roadmapSummaryFrom(json: unknown): RoadmapSummary {
  const features = (json as { features?: unknown } | undefined)?.features
  if (!Array.isArray(features)) return EMPTY_ROADMAP
  const rows = rowsOf(features)
  if (rows.length === 0) return EMPTY_ROADMAP
  const byStatus = (status: string) => rows.filter((f) => f.status === status).map((f) => f.id)
  const remaining = rows.filter((f) => f.status !== "done").map((f) => f.id)
  const inReview = byStatus("in_review")
  const merged = byStatus("merged")
  // In-review work is not startable: the audit must accept it first. It is
  // also not terminal, so it keeps the run from declaring the roadmap done.
  // An unrecognized status is corrupt data: the run ignores it (like
  // `blocked`) instead of starting work it cannot classify. It stays in
  // `remaining` so it is not lost, and `validateRoadmap` reports it.
  const runnable = (f: RoadmapRow) =>
    f.executable !== false &&
    isKnownStatus(f.status) && !TERMINAL_STATUSES.has(String(f.status)) && f.status !== "in_review" && f.status !== "merged"
  const actionable = rows.filter(runnable).map((f) => f.id)
  const doneIDs = new Set(byStatus("done"))
  // Scheduling satisfaction is deliberately wider than `done`: a merged item
  // whose own proof passed an audit (full or scoped) is in the trunk, so a
  // dependent may start against it. The status is still `merged` — only the
  // full completion audit promotes it, and the run cannot end while any
  // merged row remains (see `roadmapComplete`). Without this, a dependency
  // boundary could never release after a scoped audit, which is exactly the
  // expensive full sweep the scoped audit exists to avoid.
  const satisfiedIDs = new Set([
    ...doneIDs,
    ...rows.filter((f) => f.status === "merged" && f.audited).map((f) => f.id),
  ])
  const ready = rows
    .filter(runnable)
    .filter((f) => f.deps.every((dep) => satisfiedIDs.has(dep)))
    .map((f) => f.id)
  const blocked = byStatus("blocked")
  const byId = new Map(rows.map((row) => [row.id, row]))
  // Only blocked rows can be escalated: a merged rework row is still machine work.
  const escalated = blocked.filter((id) => byId.get(id)?.escalated === true)
  // A failed verdict on a merged row is rework, not a fresh item: the code is
  // already in the trunk and only a claim (≤ width) may touch it again.
  const rework = merged.filter((id) => byId.get(id)?.auditFailed === true)
  const blockedUnmet = blockedUnmetOf(blocked, byId, doneIDs)
  const { statuses, notes } = statusNotesOf(rows)
  const unblock = unblockOf({ rows, blocked, ready: new Set(ready), done: doneIDs, byId })
  const remediations = remediationsOf(features)
  const dependencies = dependenciesOf(rows)
  const rawById = rawByIdOf(features)
  const unverifiable = unverifiableOf({ rows, rawById, runnable })
  const notExecutable = rows.filter((f) => f.executable === false).map((f) => f.id)
  return {
    hasFeatures: true,
    inProgress: byStatus("in_progress"),
    inReview,
    ...(rework.length > 0 ? { rework } : {}),
    merged,
    remaining,
    actionable,
    ready,
    done: doneIDs.size,
    total: rows.length,
    blocked,
    blockedUnmet,
    ...(escalated.length > 0 ? { escalated } : {}),
    ...(Object.keys(statuses).length > 0 ? { statuses } : {}),
    ...(Object.keys(notes).length > 0 ? { notes } : {}),
    unblock,
    remediations,
    ...(Object.keys(dependencies).length > 0 ? { dependencies } : {}),
    order: rows.map((row) => row.id),
    satisfied: rows.filter((row) => satisfiedIDs.has(row.id)).map((row) => row.id),
    ...(unverifiable.length > 0 ? { unverifiable } : {}),
    ...(notExecutable.length > 0 ? { notExecutable } : {}),
  }
}
