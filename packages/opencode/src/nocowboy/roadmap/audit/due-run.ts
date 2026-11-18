// Recording a due audit run and describing a refusal to the conductor.

import { Autopilot } from "@/nocowboy/session/autopilot"
import { GoalService, nextInterruptedStreak, type Goal } from "@/nocowboy/session/goal"
import type { AuditMode } from "@/nocowboy/roadmap/audit-scope"
import { effectiveLast, recordAuditAttempt } from "@/nocowboy/roadmap/audit-attempts"
import { recordAuditOutcome } from "@/nocowboy/roadmap/metrics"
import { auditAttemptFrom } from "./attempts"
import { ranText } from "./due-text"
import type { AuditRun } from "./types"

/** Why the audit produced no verdict at all. */
export function refusalText(result: AuditRun): string {
  // Another process is auditing this trunk right now. Stay pending without
  // recording an attempt: the running audit owns the verdict, and a second
  // concurrent verifier would corrupt the shared build/DB/Playwright state.
  if (result.busy) {
    return `COMPLETION AUDIT is already running for this project (${result.error}); wait for it to finish.`
  }
  // Not a failing verifier — the audit could not even start (no roadmap, no
  // verifier). Fail closed, but tell the conductor the one action that can
  // unblock it: run the tool with the project's full check command.
  return [
    `COMPLETION AUDIT could not run: ${result.error}`,
    "Pick the project's full verification command and run the audit yourself:",
    'completion_audit(action="run", command="<e.g. bun run test, npm test, make check>").',
    "Do not mark the stage done and do not start new work until it passes.",
  ].join("\n")
}

/** Record the attempt everywhere the next session reads it, then describe it. */
export function recordDueRun(input: {
  root: string
  sessionID: string
  goal: Goal
  mode: AuditMode
  result: AuditRun
}): { pending: boolean; ran: boolean; text: string } {
  const { root, result, sessionID, goal } = input
  const ranMode = result.mode ?? input.mode
  // Count the streak against the durable record too: the first attempt after a
  // resume must continue the sequence instead of restarting at 1.
  const lastForState = effectiveLast({
    root,
    goalLast: goal.audit,
    head: result.head,
    done: result.done,
    mode: ranMode,
  })
  const interruptedStreak = nextInterruptedStreak({
    last: lastForState,
    head: result.head,
    done: result.done,
    mode: ranMode,
    interrupted: result.interrupted === true,
  })
  GoalService.setAudit(sessionID, {
    done: result.done,
    head: result.head,
    ok: result.ok,
    ...(result.command ? { command: result.command } : {}),
    ...(result.interrupted ? { interrupted: true } : {}),
    ...(result.interruptedReason ? { interruptedReason: result.interruptedReason } : {}),
    interruptedStreak,
    ...(result.partial ? { partial: true } : {}),
    mode: ranMode,
    ...(result.scope ? { scope: result.scope } : {}),
  })
  // Metrics are per item: record only what this audit actually moved. Writing
  // the whole merged batch is how an interrupted audit looked like it had
  // failed every row it never reached.
  recordAuditAttempt(root, auditAttemptFrom(result, ranMode, interruptedStreak))
  recordAuditOutcome({
    root,
    run: Autopilot.metricsRunId(goal),
    items: [...result.promoted, ...result.returned],
    ok: result.ok,
    ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
  })
  const scope = result.scope ?? {
    mode: ranMode,
    features: [],
    mergedSinceLast: [],
    dependents: [],
    reason: "empty scope",
  }
  return { pending: !result.ok, ran: true, text: ranText(result, ranMode, scope) }
}
