// Resolving the audit mode, scope and verifier command before any work runs.

import { Autopilot } from "@/nocowboy/session/autopilot"
import { normalizeUnreviewedDone } from "@/nocowboy/roadmap/archive"
import { computeAuditScope, type AuditMode, type AuditScope, type ScopeFeature } from "@/nocowboy/roadmap/audit-scope"
import { guardPromotionMode, requestedMode } from "@/nocowboy/roadmap/promotion-gate"
import { formatVerifyLint, lintVerify } from "@/nocowboy/roadmap/verify-lint"
import { readRoadmapFile, resolveAuditCommand, auditTimeoutMs } from "./paths"
import { type AuditInput, type AuditRun, emptyRun } from "./types"

/** Everything a run needs once the mode, scope and command are decided. */
export interface Prepared {
  input: AuditInput
  mode: AuditMode
  /** The empty run this mode starts from; later code mutates only `empty.mode`. */
  empty: AuditRun
  warnings: string[]
  roadmap: { json: unknown }
  summary: Autopilot.RoadmapSummary
  rows: any[]
  scope: AuditScope
  command: string | undefined
  timeoutMs: number
}

/**
 * Resolve mode, scope and command, or return the finished refusal.
 *
 * The two early exits are real answers, not errors to throw: a missing roadmap
 * or verifier is reported as an unstarted audit with the reason attached.
 */
export function prepareRun(input: AuditInput): { ok: true; prepared: Prepared } | { ok: false; result: AuditRun } {
  let mode: AuditMode = requestedMode(input)
  const empty: AuditRun = emptyRun(mode)
  // A direct edit to `done` must not skip the review state: normalize it first,
  // so this audit verifies it and is the only thing that can keep it done.
  const warnings: string[] = []
  const normalized = normalizeUnreviewedDone(input.root)
  if (!normalized.ok) warnings.push(`could not normalize unreviewed done items: ${normalized.error ?? "unknown error"}`)
  warnings.push(...normalized.warnings)

  const roadmap = readRoadmapFile(input.root)
  if (roadmap.error) {
    return {
      ok: false,
      result: { ...empty, warnings, error: `no readable docs/roadmap.json in ${input.root}: ${roadmap.error}` },
    }
  }
  const summary = Autopilot.roadmapSummaryFrom(roadmap.json)
  if (!summary.hasFeatures) {
    return {
      ok: false,
      result: { ...empty, warnings, error: `docs/roadmap.json in ${input.root} has no features to audit` },
    }
  }

  // Defense in depth: the entry gates already resolved the mode, but the plan
  // could have gained work since. Promotion never runs mid-plan.
  const guard = guardPromotionMode({ mode, actionable: summary.actionable })
  if (guard.note) warnings.push(guard.note)
  if (guard.degraded) empty.mode = guard.mode
  mode = guard.mode

  const rows: any[] = Array.isArray((roadmap.json as any)?.features) ? (roadmap.json as any).features : []
  const scope = computeAuditScope(rows as ScopeFeature[], { mode })
  // Visible before any work runs: the plan's own verify lists are the reason a
  // wave costs what it costs (ADR-031 D4). A warning, not a refusal.
  warnings.push(...formatVerifyLint(lintVerify(rows)))

  // A scoped audit runs the scope's own directives only: it never shells out to
  // the whole-project verifier, which is the expensive half of a full sweep.
  const command = mode === "full" ? resolveAuditCommand(input.root, input.command, "all") : undefined
  if (mode === "full" && !command) {
    return {
      ok: false,
      result: {
        ...empty,
        warnings,
        error: "no roadmap verifier found; pass command=... (for example `bun run scripts/verify-roadmap.ts`)",
        done: summary.done,
        total: summary.total,
        inProgress: summary.inProgress,
      },
    }
  }
  return {
    ok: true,
    prepared: {
      input,
      mode,
      empty,
      warnings,
      roadmap: { json: roadmap.json },
      summary,
      rows,
      scope,
      command,
      timeoutMs: input.timeoutMs ?? auditTimeoutMs(),
    },
  }
}
