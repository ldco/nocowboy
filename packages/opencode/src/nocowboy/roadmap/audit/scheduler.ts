// The harness-facing gate: run the completion audit only when it is due.

import { Autopilot } from "@/nocowboy/session/autopilot"
import { resolveAuditMode, type AuditMode } from "@/nocowboy/roadmap/audit-scope"
import { auditAttemptNeeded, auditPending, type Goal } from "@/nocowboy/session/goal"
import {
  effectiveLast,
  escalationNeeded,
  latestAttempt,
  readAuditAttempts,
  type AuditState,
} from "@/nocowboy/roadmap/audit-attempts"
import { head, readRoadmapFile } from "./paths"
import { escalateStuckAudit } from "./escalation"
import { recordDueRun, refusalText } from "./due-run"
import { run } from "./runner"
import { worktreesBlockingAudit } from "./worktrees"

/** The freshest summary, once no open worktree is holding the audit back. */
async function settledSummary(root: string, goal: Goal | undefined): Promise<Autopilot.RoadmapSummary | undefined> {
  const current = readRoadmapFile(root)
  if (current.error) return undefined
  const summary = Autopilot.roadmapSummaryFrom(current.json)
  if (summary.inReview.length > 0 || summary.inProgress.length > 0) return summary
  // An open task worktree is unfinished work even when the roadmap row still
  // says `planned` (the crash hit between `worktree start` and the metadata
  // write). `status` reconciles first, so it can turn a false `merged` back
  // into `in_progress`; the plan must be re-read after it, or the audit
  // decision would be made from the state the reconcile just corrected.
  const blocked = await worktreesBlockingAudit(root)
  if (blocked.length > 0) return undefined
  const fresh = readRoadmapFile(root)
  return fresh.error ? undefined : Autopilot.roadmapSummaryFrom(fresh.json)
}

/**
 * The harness-facing gate: run completion-audit only when it is due, no stage is in
 * progress, and the last failed attempt was at a different HEAD/done state.
 * The loop calls this; keeping the decision here makes it testable end-to-end.
 */
export async function runIfDue(input: {
  root: string
  sessionID: string
  goal: Goal | undefined
}): Promise<{ pending: boolean; ran: boolean; text: string }> {
  if (!input.goal?.roadmap) return { pending: false, ran: false, text: "" }
  // The audit is due only when merged work waits for completion-audit AND the run has
  // nothing it can start (see `auditPending`). Re-read the roadmap here so the
  // gate sees the freshest trunk, not a stale caller snapshot.
  const summary = await settledSummary(input.root, input.goal)
  if (!summary || !auditPending(input.goal, summary)) return { pending: false, ran: false, text: "" }

  // Resume and finish never run the whole archive: `--all` is an explicit
  // request (the release audit), never an implicit consequence of "nothing is
  // actionable". While work remains a boundary only needs the scoped check;
  // when nothing is actionable the completion audit verifies every merged row
  // plus its one-hop dependents and promotes the passing ones. Both are bounded
  // by the work in flight, not by the 321-feature history.
  // The same gate the manual entry points use: a promoting mode only when the
  // run has drained. `resolveAuditMode` is the single copy of that rule.
  const decision = resolveAuditMode({ actionable: summary.actionable })
  const mode: AuditMode = decision.ok ? decision.mode : "scoped"
  const headNow = head(input.root)
  // One verdict per (HEAD, done, mode). `done` must be the PLAIN done count —
  // exactly what `setAudit` stores via `result.done` — otherwise a merged item
  // makes the computed value drift from the stored one and every turn replays
  // the audit at an unchanged state. A new HEAD (any merge or fix commit)
  // re-arms it; merged items do not count as done here.
  //
  // The verdict comes from the goal OR the project-level attempt record: a
  // resumed roadmap writes a fresh goal, and without the durable record its
  // no-progress streak is lost and the same sweep restarts from zero.
  const state: AuditState = { head: headNow, done: summary.done, mode }
  const last = effectiveLast({
    root: input.root,
    goalLast: input.goal.audit,
    head: headNow,
    done: summary.done,
    mode,
  })
  if (!auditAttemptNeeded({ pending: true, inProgress: [], head: headNow, done: summary.done, last, mode })) {
    // Three interruptions at one state made no progress: file the P1 once and
    // tell the human the cure instead of spawning an identical attempt.
    if (last && escalationNeeded({ recorded: latestAttempt(readAuditAttempts(input.root), state), last })) {
      escalateStuckAudit(input.root, input.sessionID, state, last)
    }
    return {
      pending: true,
      ran: false,
      text: Autopilot.auditInstruction({
        pending: true,
        merged: input.goal.mergedSinceAudit,
        last,
        manual: true,
      }),
    }
  }

  // Two-tier audit: a boundary verifies only its scope's directives and never
  // promotes; the completion sweep runs when nothing is actionable and is the
  // only promotion path.
  const metricsRun = Autopilot.metricsRunId(input.goal)
  const result = await run({
    root: input.root,
    mode,
    sessionID: input.sessionID,
    ...(metricsRun ? { run: metricsRun } : {}),
  })
  if (result.busy || result.error) return { pending: true, ran: false, text: refusalText(result) }
  return recordDueRun({ root: input.root, sessionID: input.sessionID, goal: input.goal, mode, result })
}
