// The durable form of one audit attempt.

import { BuildIdentity } from "@/nocowboy/build-identity"
import type { AuditMode } from "@/nocowboy/roadmap/audit-scope"
import type { AuditAttempt } from "@/nocowboy/roadmap/audit-attempts"
import type { AuditRun } from "./types"

/**
 * The durable form of one audit attempt. Written after every attempt that
 * actually started — including an interruption — so the next session can decide
 * "this state has been tried three times" without asking the old session.
 */
export function auditAttemptFrom(result: AuditRun, mode: AuditMode, interruptedStreak: number): AuditAttempt {
  return {
    head: result.head,
    done: result.done,
    ok: result.ok,
    at: Date.now(),
    mode,
    interruptedStreak,
    promoted: result.promoted.length,
    returned: result.returned.length,
    ...(result.command ? { command: result.command } : {}),
    ...(result.interrupted ? { interrupted: true } : {}),
    ...(result.interruptedReason ? { interruptedReason: result.interruptedReason } : {}),
    ...(result.partial ? { partial: true } : {}),
    ...(result.wave ? { remaining: result.wave.remaining } : {}),
    ...(result.scope ? { scopeSize: result.scope.features.length } : {}),
    ...(result.durationMs >= 0 ? { durationMs: result.durationMs } : {}),
    buildId: BuildIdentity.id(),
  }
}
