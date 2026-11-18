// Public shapes of the completion audit: what a run returns and what the
// verifier bookkeeping persists.

import type * as FullAudit from "@/nocowboy/audit/full-report"
import type { AuditMode, AuditScope } from "@/nocowboy/roadmap/audit-scope"
import type { QualityTicketResult, ReviewQualitySummary } from "@/nocowboy/roadmap/review-quality"

/**
 * Cost counters for one audit. Scope size / directives / duration / the
 * project-wide run count make the price of a dependency boundary measurable
 * instead of anecdotal.
 */
export interface AuditMetricsSnapshot {
  scopeSize: number
  directives: number
  durationMs: number
  /** All audits recorded for this project root, including this one. */
  runs: number
  fullRuns: number
  scopedRuns: number
  /** Completion audits: scoped scope, but they promote. */
  completionRuns: number
}

export interface AuditSkippedDirective {
  id: string
  directive: string
  reason: string
}

export interface AuditRun {
  /** The verifier exited 0. */
  ok: boolean
  /** Why the audit could not be started (no roadmap, no command). */
  error?: string
  /** Full completion sweep or scoped dependency-boundary check. */
  mode?: AuditMode
  /** Reviewer precision and the escaped defects found in this run. */
  reviewQuality?: ReviewQualitySummary
  /** The durable backlog record opened when precision fell below threshold. */
  qualityTicket?: QualityTicketResult
  /** The deterministic set of features this verdict covered. */
  scope?: AuditScope
  /** Cost of this run (see `AuditMetricsSnapshot`). */
  metrics?: AuditMetricsSnapshot
  /** Directives that could not be executed, listed instead of hidden. */
  skipped?: AuditSkippedDirective[]
  command?: string
  head: string
  done: number
  total: number
  inProgress: string[]
  exitCode?: number
  timedOut?: boolean
  /** The verifier never reached a verdict (cancel/timeout/SIGKILL). */
  interrupted?: boolean
  /** Why the attempt was interrupted: cancel signal, timeout, or exit signal. */
  interruptedReason?: string
  /**
   * A wave stopped before draining its scope (budget or wave limit). The work it
   * did is durable; the next run resumes from the remaining merged rows.
   */
  partial?: boolean
  /** How far a completion wave got (see `runCompletionWave`). */
  wave?: { processed: number; remaining: number; promoted: string[]; returned: string[] }
  output: string
  durationMs: number
  /** In-review items the passing audit promoted to done. */
  promoted: string[]
  /** Merged items the failing audit returned to rework (they stay `merged`). */
  returned: string[]
  /** Merged items the audit accepted but could not promote (no batch evidence). */
  held?: string[]
  /** Done features the failing audit re-opened for a fix (self-heal). */
  reopened?: string[]
  /** Non-fatal problems while persisting the review result. */
  warnings: string[]
  /** Another audit for this project root holds the single-flight lock. */
  busy?: boolean
  /** The full code audit (`audit project-audit`) run as part of completion-audit, when adopted. */
  codeAudit?: { command: string; ok: boolean; exitCode: number }
  /** Automatic `docs/audit/<date>-completion-audit.md` artifact written after the run. */
  fullReport?: { ok: boolean; path?: string; error?: string }
}

export interface AuditInput {
  root: string
  command?: string
  /**
   * The session that owns this audit, when one exists. Escalations filed for a
   * human-blocked item are attributed to it; without a session they are filed
   * project-scoped (the tool accepts both).
   */
  sessionID?: string
  /**
   * Pre-flight ("active") vs completion ("all"). See `resolveAuditCommand`.
   * Defaults to "all": a manual/forced audit is a full regression sweep.
   */
  scope?: "active" | "all"
  /**
   * Audit mode. `full` is the explicit whole-roadmap sweep (`--all`, only from
   * a requested release audit); `scoped` is the early dependency-boundary check
   * of merged-since-last plus one-hop dependents; `completion` verifies every
   * merged row plus its one-hop dependents and promotes the passing ones to
   * `done` without ever running the whole archive. Defaults from `scope`:
   * "all" -> full, "active" -> scoped.
   */
  mode?: AuditMode
  timeoutMs?: number
  /** Tool-call abort signal: a deadline or Esc must kill the verifier tree. */
  signal?: AbortSignal
  /** Streams a visible line for the tool/chat row while the audit runs. */
  onProgress?: (line: string) => void
  /**
   * Write the durable completion report after a completion ("all") audit. It
   * runs alongside the roadmap verifier, never replaces it, and is 0 LLM: it
   * aggregates the recorded review verdicts and the deterministic scan. A code
   * audit is a `project-audit`, not this. Defaults to true.
   */
  fullReport?: boolean
  /**
   * The metrics run this audit belongs to. When set, escaped defects found in
   * items the run accepted are recorded there and the review quality is
   * printed with the verdict.
   */
  run?: string
  /**
   * Injectable report runner (tests); defaults to the scan-only completion
   * artifact. `audit: false` and `completion: true` are always passed, so a
   * completion audit cannot start an LLM pass even if the default changes.
   */
  fullReportRunner?: (input: {
    root: string
    signal?: AbortSignal
    onProgress?: (line: string) => void
    audit?: boolean
    completion?: boolean
    review?: FullAudit.AuditReportReview
  }) => Promise<FullAudit.FullAuditReportResult>
  /**
   * Run the in-process full code audit (`scripts/audit-ci.ts --full`) before the
   * roadmap verifier. Defaults to true: a failing codebase must not promote.
   * The audit orchestrator runs the full scan itself and passes `false`, so the
   * completion audit pays for one scan instead of two.
   */
  codeAudit?: boolean
}

/** A failed verify directive with the item it belongs to. */
export interface InReviewFailure {
  id: string
  text: string
  /** The directive that failed, so a repair plan can name it. */
  directive?: string
}

/** The result of verifying one feature's own proof in the trunk. */
export interface VerifyFeatureResult {
  id: string
  failures: InReviewFailure[]
  skipped: AuditSkippedDirective[]
  directives: number
  timedOut: boolean
  cancelled: boolean
  cancelReason?: string
}

/** The audit did not run; every field is an honest empty. */
export function emptyRun(mode: AuditMode = "full"): AuditRun {
  return {
    ok: false,
    mode,
    scope: { mode, features: [], mergedSinceLast: [], dependents: [], reason: "the audit did not run" },
    metrics: {
      scopeSize: 0,
      directives: 0,
      durationMs: 0,
      runs: 0,
      fullRuns: 0,
      scopedRuns: 0,
      completionRuns: 0,
    },
    skipped: [],
    head: "",
    done: 0,
    total: 0,
    inProgress: [],
    output: "",
    durationMs: 0,
    promoted: [],
    returned: [],
    warnings: [],
  }
}
