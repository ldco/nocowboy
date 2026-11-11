/**
 * Persistent operation log for the Activity tab.
 *
 * The chat is a transcript; this is the operator's view of it: every tool
 * operation with a timestamp, its live status and how long it took. Running
 * entries stay at the top and update in place, so a long merge never looks like
 * a frozen screen. Session tool parts are persisted by the server, so the log
 * survives reconnects and restarts.
 */

export type ActivityStatus = "running" | "success" | "error"

export type ActivityEntry = {
  id: string
  tool: string
  status: ActivityStatus
  started: number
  ended?: number
  durationMs?: number
  summary?: string
  output?: string
  ok?: boolean
}

type ToolPartLike = {
  id?: string
  type?: string
  tool?: string
  state?: {
    status?: string
    title?: string
    error?: string
    input?: Record<string, unknown>
    metadata?: Record<string, unknown>
    time?: { start?: number; end?: number }
  }
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function summaryOf(part: ToolPartLike): string | undefined {
  const state = part.state
  if (!state) return undefined
  if (state.title) return state.title
  const input = state.input ?? {}
  const keys = ["description", "command", "filePath", "pattern", "id", "action", "prompt", "url"]
  for (const key of keys) {
    const value = stringValue(input[key])
    if (value) return value.length > 64 ? `${value.slice(0, 61)}…` : value
  }
  return undefined
}

/**
 * Build the newest-first activity list. `now` is injectable so duration and
 * "still running" behavior are testable without a real clock.
 */
export function collectActivity(input: {
  messages: ReadonlyArray<{ id: string }>
  parts: Record<string, ReadonlyArray<ToolPartLike> | undefined>
  limit?: number
  now?: number
}): ActivityEntry[] {
  const now = input.now ?? Date.now()
  const entries: ActivityEntry[] = []
  for (const message of input.messages) {
    for (const part of input.parts[message.id] ?? []) {
      if (part.type !== "tool" || !part.tool) continue
      const state = part.state
      if (!state || state.status === "pending") continue
      const started = state.time?.start
      if (typeof started !== "number") continue
      const running = state.status === "running"
      const failed = state.status === "error" || state.status === "timed_out" || state.metadata?.ok === false
      const ended = running ? undefined : state.time?.end
      entries.push({
        id: part.id ?? `${message.id}:${part.tool}`,
        tool: part.tool,
        status: running ? "running" : failed ? "error" : "success",
        started,
        ...(ended !== undefined ? { ended } : {}),
        durationMs: Math.max(0, (ended ?? now) - started),
        summary: summaryOf(part),
        output: stringValue(state.metadata?.progress) ?? stringValue(state.metadata?.output),
        ...(state.metadata?.ok !== undefined ? { ok: state.metadata.ok === true } : {}),
      })
    }
  }
  entries.sort((a, b) => {
    // Running work is always first; then newest first.
    if (a.status === "running" && b.status !== "running") return -1
    if (b.status === "running" && a.status !== "running") return 1
    return b.started - a.started
  })
  return entries.slice(0, input.limit ?? 60)
}

/**
 * The Activity tab's global status line. Kept pure so the "one truth" rule is
 * testable: an auditing run is never presented as idle, a busy system that has
 * gone silent is called out, and background work is not hidden.
 */
export type SystemStatus = {
  /** The server reports the session as busy (a turn or tool is running). */
  busy: boolean
  /** A roadmap audit tool is currently running. */
  auditing: boolean
  /** Tool rows with status `running`. */
  runningTools: number
  /** Background processes that have not terminated. */
  background: number
  /** Milliseconds since the last observable update while busy. */
  silentMs: number
}

export type SystemStatusLine =
  | { key: "activity.systemUnresponsive"; params: { seconds: number } }
  | { key: "activity.systemCompletionAudit"; params: { tools: number } }
  | { key: "activity.systemWorking"; params: { tools: number } }
  | { key: "activity.systemBackground"; params: { count: number } }
  | { key: "activity.systemIdle"; params: Record<string, never> }

/** A busy turn with no update for this long is shown as unresponsive. */
export const SYSTEM_SILENT_MS = 30_000

export function systemStatusLine(state: SystemStatus): SystemStatusLine {
  // A running tool IS activity. A five-minute build, sleep or audit streams no
  // tokens, and the old order called that "unresponsive" while the tool was
  // happily working — a red lie in the sidebar. Silence is only suspicious when
  // the busy turn has NO tool in flight (the model/provider stopped streaming).
  if (state.auditing) return { key: "activity.systemCompletionAudit", params: { tools: state.runningTools } }
  if (state.runningTools > 0) return { key: "activity.systemWorking", params: { tools: state.runningTools } }
  if (state.busy && state.silentMs >= SYSTEM_SILENT_MS) {
    return { key: "activity.systemUnresponsive", params: { seconds: Math.floor(state.silentMs / 1000) } }
  }
  if (state.busy) return { key: "activity.systemWorking", params: { tools: state.runningTools } }
  if (state.background > 0) return { key: "activity.systemBackground", params: { count: state.background } }
  return { key: "activity.systemIdle", params: {} }
}
