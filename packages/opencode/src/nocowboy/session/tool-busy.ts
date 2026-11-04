/**
 * nocowboy_change — tracks whether a session currently has a tool execution in flight.
 *
 * A tool the model is blocked on (`question` waiting for the user, a permission prompt, or any
 * long-running command) keeps the AI SDK's stream open with no provider events. The idle watchdog
 * cannot tell that apart from a stalled provider, so it aborted healthy turns after the idle
 * budget — measured 2026-09-15: the default 300s silently killed every turn that asked a question,
 * and the user's answers arrived after the turn had already been aborted.
 *
 * The tool wrapper in `session/prompt.ts` marks the session busy for the duration of each
 * execution; `session/processor.ts` passes {@link isBusy} into the LLM stream so the idle timeout
 * re-arms instead of aborting while a tool is running.
 *
 * Incident 2026-11-04: the suppression was unbounded. A tool that hung for 67 minutes kept
 * `isBusy` true forever, and the watchdog re-armed until the process was killed by hand. A busy
 * flag is now a LEASE: it expires unless the tool heartbeat refreshes it. A tool that stops
 * heartbeating therefore trips the watchdog like any other stall.
 */
export namespace ToolBusy {
  /** Longest a busy flag shields the watchdog without a heartbeat. */
  export const DEFAULT_LEASE_MS = 120_000

  type Lease = { count: number; expiresAt: number; leaseMs: number }

  const leases = new Map<string, Lease>()

  export function enter(sessionID: string, leaseMs = DEFAULT_LEASE_MS) {
    const now = Date.now()
    // Never allow an infinite/negative lease: a busy flag must always expire.
    const bounded = Number.isFinite(leaseMs) && leaseMs > 0 ? Math.max(1_000, Math.floor(leaseMs)) : DEFAULT_LEASE_MS
    const current = leases.get(sessionID)
    if (current) {
      current.count += 1
      current.expiresAt = now + bounded
      current.leaseMs = bounded
      return
    }
    leases.set(sessionID, { count: 1, expiresAt: now + bounded, leaseMs: bounded })
  }

  /** Refresh the lease. Called from the in-flight tool heartbeat. */
  export function touch(sessionID: string) {
    const current = leases.get(sessionID)
    if (!current) return
    current.expiresAt = Date.now() + current.leaseMs
  }

  export function leave(sessionID: string) {
    const current = leases.get(sessionID)
    if (!current) return
    const next = current.count - 1
    if (next > 0) current.count = next
    else leases.delete(sessionID)
  }

  /** True only while a tool is in flight AND its lease has not expired. */
  export function isBusy(sessionID: string, now = Date.now()) {
    const current = leases.get(sessionID)
    if (!current) return false
    if (current.expiresAt <= now) return false
    return current.count > 0
  }

  export function leaseRemainingMs(sessionID: string, now = Date.now()) {
    const current = leases.get(sessionID)
    if (!current) return 0
    return Math.max(0, current.expiresAt - now)
  }

  /** Test/GC hook: forget a session's lease without a matching leave. */
  export function clear(sessionID: string) {
    leases.delete(sessionID)
  }

  export function reset() {
    leases.clear()
  }
}
