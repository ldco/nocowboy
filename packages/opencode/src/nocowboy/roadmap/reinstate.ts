// Return wrongly promoted rows to "Awaiting completion audit".
//
// A completion audit that ran mid-plan wrote `done` and archived the rows
// (PM4, 2026-11-14: 39 rows with 18 startable). The first repair was a hand
// edit of two JSON files; ADR-023 D5 says a repair is a command with proof, so
// this module is the deterministic, idempotent half of `roadmap
// reinstate-promoted`.
//
// The plan is pure: the caller supplies `inHead`, which the CLI answers with
// `git merge-base --is-ancestor <sha> HEAD`. A row is restored only when it
// carries a PASSING audit verdict and a merge commit that is provably in the
// trunk — the same two facts that made its promotion legal in the first place.

import { normalizeStatus } from "./status"
import type { RoadmapFeature, RoadmapFile } from "./archive"

export interface ReinstateCandidate {
  id: string
  /** The commit that proves the merge is in the trunk. */
  mergedSha: string
}

export interface ReinstateSkip {
  id: string
  reason: string
}

export interface ReinstatePlan {
  /** Rows to move back into `docs/roadmap.json` as `merged`. */
  restore: ReinstateCandidate[]
  /** Rows that stay archived, with the exact reason. */
  skipped: ReinstateSkip[]
  /** The active file after the move (unchanged when `restore` is empty). */
  active: RoadmapFile
  /** The archive after the move, or undefined when no archive exists. */
  finished?: RoadmapFile
}

function reviewOf(feature: RoadmapFeature): { audit?: { ok?: unknown }; merged_sha?: unknown } | undefined {
  const review = (feature as { review?: unknown }).review
  return review && typeof review === "object" ? (review as { audit?: { ok?: unknown }; merged_sha?: unknown }) : undefined
}

/** The audit-time window as the operator wrote it (ISO-8601). */
interface AuditWindow {
  since?: string
  until?: string
}

function auditWindow(since: string | undefined, until: string | undefined): AuditWindow | undefined {
  if (!since && !until) return undefined
  return { ...(since ? { since } : {}), ...(until ? { until } : {}) }
}

/** A row is in the window only when its audit timestamp fits; no timestamp never fits. */
function insideWindow(audit: unknown, window: AuditWindow): boolean {
  const at = audit && typeof audit === "object" ? Date.parse(String((audit as { at?: unknown }).at ?? "")) : Number.NaN
  if (Number.isNaN(at)) return false
  if (window.since !== undefined && at < Date.parse(window.since)) return false
  if (window.until !== undefined && at > Date.parse(window.until)) return false
  return true
}

function mergedShaOf(feature: RoadmapFeature): string {
  const sha = reviewOf(feature)?.merged_sha
  return typeof sha === "string" ? sha.trim() : ""
}

/**
 * Which archived rows a mid-plan promotion wrongly completed.
 *
 * A legacy `done` row that predates the review trail has no passing verdict and
 * is therefore never restored: there is nothing that proves it was promoted by
 * a completion run rather than finished for real.
 */
type RowDecision =
  | { kind: "restore"; candidate: ReinstateCandidate }
  | { kind: "keep"; skip?: ReinstateSkip }
  | { kind: "drop" }

/** Classify one archived row: restore it, keep it, or ignore a row with no id. */
function classifyRow(
  feature: RoadmapFeature,
  ctx: { activeIds: ReadonlySet<string>; inHead: (sha: string) => boolean; window?: AuditWindow },
): RowDecision {
  const id = typeof feature?.id === "string" ? feature.id : ""
  if (!id) return { kind: "drop" }
  if (normalizeStatus(feature.status) !== "done") return { kind: "keep" }
  if (ctx.activeIds.has(id)) return { kind: "keep", skip: { id, reason: "already in the active roadmap" } }
  const review = reviewOf(feature)
  if (review?.audit?.ok !== true) {
    return {
      kind: "keep",
      skip: { id, reason: "no passing audit verdict — it was not promoted by a completion run" },
    }
  }
  const sha = mergedShaOf(feature)
  if (!sha) return { kind: "keep", skip: { id, reason: "no merged_sha — the merge cannot be proven" } }
  if (!ctx.inHead(sha)) {
    return { kind: "keep", skip: { id, reason: `merged_sha ${sha.slice(0, 12)} is not in HEAD` } }
  }
  if (ctx.window && !insideWindow(review.audit, ctx.window)) {
    return {
      kind: "keep",
      skip: { id, reason: `its audit is outside ${ctx.window.since ?? "…"} .. ${ctx.window.until ?? "…"}` },
    }
  }
  return { kind: "restore", candidate: { id, mergedSha: sha } }
}

export function planReinstate(input: {
  active: RoadmapFile
  finished?: RoadmapFile
  /** Trunk ancestry probe; the CLI passes `git merge-base --is-ancestor`. */
  inHead: (sha: string) => boolean
  /**
   * Optional audit-time window (ISO-8601). Without it every audited `done` row
   * is a candidate — including the ones a drained run promoted legitimately —
   * so a repair must name WHEN the mid-plan promotions happened.
   */
  since?: string
  until?: string
}): ReinstatePlan {
  const activeFeatures = [...(input.active.features ?? [])]
  const ctx = {
    activeIds: new Set(activeFeatures.map((feature) => feature.id)),
    inHead: input.inHead,
    ...(auditWindow(input.since, input.until) ? { window: auditWindow(input.since, input.until) } : {}),
  }
  const restore: ReinstateCandidate[] = []
  const skipped: ReinstateSkip[] = []
  const keep: RoadmapFeature[] = []

  for (const feature of input.finished?.features ?? []) {
    const decision = classifyRow(feature, ctx)
    if (decision.kind === "drop") continue
    if (decision.kind === "restore") {
      // The review block is preserved verbatim: it is the evidence that the code
      // is in the trunk, and the next completion audit decides the promotion.
      activeFeatures.push({ ...feature, status: "merged" })
      restore.push(decision.candidate)
      continue
    }
    keep.push(feature)
    if (decision.skip) skipped.push(decision.skip)
  }

  if (restore.length === 0) return { restore, skipped, active: input.active, ...(input.finished ? { finished: input.finished } : {}) }
  return {
    restore,
    skipped,
    active: { ...input.active, features: activeFeatures },
    ...(input.finished ? { finished: { ...input.finished, features: keep } } : {}),
  }
}
