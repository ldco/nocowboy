/**
 * Machine-readable TUI startup marker.
 *
 * The perf harness must know when the first *usable* frame is on screen, not
 * when the process printed ANSI bytes or when a loading spinner appeared. The
 * TUI emits this one line on stderr after the ready subtree has rendered and
 * the renderer has completed the corresponding native frame. The harness reads
 * the marker instead of scraping terminal output.
 *
 * It is opt-in: nothing is written unless `NOCOWBOY_PERF_READY=1`, so normal
 * user sessions keep a clean stderr.
 */

export const READY_MARKER_EVENT = "tui.ready" as const
export const READY_MARKER_PREFIX = "NOCOWBOY_READY "
export const READY_MARKER_ENV = "NOCOWBOY_PERF_READY"

export type ReadyMarker = {
  event: typeof READY_MARKER_EVENT
  /** Milliseconds since process start, from `performance.now()`. */
  t_ms: number
  pid: number
  /** Renderer frame id the usable tree first appeared in. */
  frame_id?: number
}

export function readyMarkerEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = env[READY_MARKER_ENV]
  return value === "1" || value?.toLowerCase() === "true"
}

export function formatReadyMarker(input: Omit<ReadyMarker, "event">): string {
  return `${READY_MARKER_PREFIX}${JSON.stringify({ event: READY_MARKER_EVENT, ...input })}`
}

/**
 * Parses one stderr line. The prefix may be preceded by unrelated log output,
 * so the JSON is taken from the first marker prefix on the line.
 */
export function parseReadyMarkerLine(line: string): ReadyMarker | null {
  const index = line.indexOf(READY_MARKER_PREFIX)
  if (index === -1) return null
  const raw = line.slice(index + READY_MARKER_PREFIX.length).trim()
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (record.event !== READY_MARKER_EVENT) return null
  if (typeof record.t_ms !== "number" || !Number.isFinite(record.t_ms) || record.t_ms < 0) return null
  if (!Number.isInteger(record.pid) || (record.pid as number) <= 0) return null
  if (
    record.frame_id !== undefined &&
    (!Number.isInteger(record.frame_id) || (record.frame_id as number) < 0)
  ) {
    return null
  }
  return {
    event: READY_MARKER_EVENT,
    t_ms: record.t_ms,
    pid: record.pid as number,
    ...(record.frame_id !== undefined ? { frame_id: record.frame_id as number } : {}),
  }
}

/** Writes the marker once. Returns false when the env gate is off. */
export function emitReadyMarker(
  input: Omit<ReadyMarker, "event">,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!readyMarkerEnabled(env)) return false
  process.stderr.write(formatReadyMarker(input) + "\n")
  return true
}
