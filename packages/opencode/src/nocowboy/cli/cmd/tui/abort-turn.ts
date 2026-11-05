/**
 * Bounded interrupt for ESC / "stop turn".
 *
 * The abort request used to have no client-side deadline: when the server was
 * unreachable or wedged, the promise never settled, the TUI stayed in its
 * "stopping" state and the user saw nothing happen. Five seconds is longer than
 * the server's own 3s cancel budget, so a healthy server always answers first.
 */
export const TURN_ABORT_TIMEOUT_MS = 5_000

export function turnAbortSignal(): AbortSignal {
  return AbortSignal.timeout(TURN_ABORT_TIMEOUT_MS)
}

/** The abort request itself timed out or was aborted, not rejected by the server. */
export function isTurnAbortTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
}
