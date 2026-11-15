// Defense in depth for the one promotion path.
//
// `resolveAuditMode` is the single gate every entry point calls, but it guards
// the ENTRY: a caller that already passed it can still hand `run({ mode:
// "completion" })` a plan that gained startable work in the meantime, and any
// future caller could bypass the gate entirely. The wave then settles every
// merged row with `promote: true` (`audit.ts` runCompletionWave), which is
// exactly how PM4 promoted 39 merged rows mid-plan on 2026-11-14.
//
// This module is the last line: given the mode and a FRESH startable set read
// inside the trunk lock, it never returns "completion" while work is startable.

import { resolveAuditMode, type AuditMode } from "./audit-scope"

/** The mode the audit may actually run, and why it changed. */
export interface PromotionGuard {
  /** The mode the audit may run. */
  mode: AuditMode
  /** True when a requested completion sweep was refused mid-plan. */
  degraded: boolean
  /** Human-readable reason; present only when `degraded`. */
  note?: string
}

/**
 * The requested mode from the legacy `scope` field. Moved out of `runLocked` so
 * the mapping has one home; "all" is the completion sweep, "active" the cheap
 * boundary check, and an explicit mode always wins.
 */
export function requestedMode(input: { mode?: AuditMode; scope?: "active" | "all" }): AuditMode {
  return input.mode ?? (input.scope === "active" ? "scoped" : "full")
}

/**
 * Refuse to promote while the plan can still start work.
 *
 * A promoting mode is legal only when the run has drained (the canon moment of
 * completion-audit). Anything startable means the merged rows are not yet the
 * completion boundary: run the scoped boundary check instead, which records
 * evidence and never promotes. Pure: the caller reads the roadmap.
 */
export function guardPromotionMode(input: {
  mode: AuditMode
  /** `RoadmapSummary.actionable` read inside the trunk lock, not a stale copy. */
  actionable: readonly string[]
}): PromotionGuard {
  if (input.mode !== "completion") return { mode: input.mode, degraded: false }
  const decision = resolveAuditMode({ requested: "completion", actionable: input.actionable })
  if (decision.ok) return { mode: decision.mode, degraded: false }
  return {
    mode: "scoped",
    degraded: true,
    note:
      `promotion refused mid-plan: ${decision.startable.length} startable item(s) remain; ` +
      `the completion audit that promotes merged rows runs only when the run has drained`,
  }
}
