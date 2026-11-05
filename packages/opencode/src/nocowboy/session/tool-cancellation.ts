/**
 * nocowboy_change — per-session cancellation for in-flight tool calls.
 *
 * A tool runs in its own runtime fiber (`EffectBridge.promise` starts a separate
 * root fiber from the AI SDK's `execute` callback). Interrupting the session's
 * run fiber therefore does NOT interrupt that tool: only the AI SDK's
 * `abortSignal` can, and only if the tool actually observes it. When the turn
 * fiber is stuck in an uninterruptible region, or the tool ignores the signal,
 * ESC used to have no effect and the session stayed busy until the tool's
 * 20-minute deadline.
 *
 * Every tool execution registers a controller here. `SessionRunState.cancel`
 * aborts all of them directly, so stopping a turn reaches the tool layer even
 * when the turn fiber cannot be interrupted.
 */
export namespace ToolCancellation {
  type Entry = { readonly controller: AbortController }

  const active = new Map<string, Set<Entry>>()

  /**
   * Register one in-flight tool. Returns the signal to merge into the tool's
   * own abort signal and a release function that MUST be called when the tool
   * settles (success, failure or interruption).
   */
  export function register(sessionID: string): { signal: AbortSignal; release: () => void } {
    const entry: Entry = { controller: new AbortController() }
    const set = active.get(sessionID) ?? new Set<Entry>()
    set.add(entry)
    active.set(sessionID, set)
    return {
      signal: entry.controller.signal,
      release() {
        const current = active.get(sessionID)
        if (!current) return
        current.delete(entry)
        if (current.size === 0) active.delete(sessionID)
      },
    }
  }

  /**
   * Abort every tool in flight for the session. Safe to call repeatedly.
   *
   * The entries stay registered until each tool's own `release()` runs: a tool
   * that is finalizing (killing a process group, truncating output) is still
   * in flight, and `count()` must tell the processor not to mark its part as
   * an orphan. Clearing the set here made every abort look settled and raced
   * the finalization (the 2026-11-05 cancel regression).
   */
  export function abort(sessionID: string) {
    const current = active.get(sessionID)
    if (!current) return
    for (const entry of current) entry.controller.abort()
  }

  export function count(sessionID: string) {
    return active.get(sessionID)?.size ?? 0
  }

  /** Test/GC hook. */
  export function reset() {
    active.clear()
  }
}
