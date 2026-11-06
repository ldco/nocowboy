/**
 * Bridge between session facts and the pure `ProgressDetector`.
 *
 * The TUI already holds the authoritative session snapshot (messages, tool
 * parts, pending permissions/questions, diff, todos). This adapter observes
 * that snapshot and turns only *changes* into progress facts, so polling the
 * same state every second cannot keep a stuck agent alive.
 *
 * It is framework-agnostic by design: it takes plain data and an explicit
 * `now`, which is what makes the stall rules testable with a fake clock.
 */
import { ProgressDetector, type AgentProgressView } from "./progress"

export type ProgressToolPart = {
  id?: string
  type?: string
  tool?: string
  state?: {
    status?: string
    input?: Record<string, unknown>
    metadata?: Record<string, unknown>
    time?: { start?: number; end?: number }
  }
}

export type SessionProgressSnapshot = {
  id: string
  label?: string
  teamID?: string
  /** SessionStatus type: idle / busy / retry / offline. Absent means idle. */
  status?: string
  messages: ReadonlyArray<{ id: string }>
  parts: Record<string, ReadonlyArray<ProgressToolPart> | undefined>
  /** Pending permission prompts for this session. */
  permissions?: number
  /** Pending questions for this session. */
  questions?: number
  diff?: ReadonlyArray<{ file?: string; patch?: string; additions?: number; deletions?: number }>
  todos?: ReadonlyArray<{ content?: string; status?: string }>
}

type Cursor = {
  running: Set<string>
  completed: Set<string>
  diff?: string
  todo?: string
  waiting?: "permission" | "question"
}

function isSuccess(part: ProgressToolPart): boolean {
  return part.state?.status === "completed" && part.state.metadata?.ok !== false
}

function toolSignature(part: ProgressToolPart): string {
  const input = part.state?.input ?? {}
  return `${part.tool ?? "tool"}:${JSON.stringify(input)}`
}

function partID(part: ProgressToolPart, index: number, messageID: string): string {
  return part.id ?? `${messageID}:${part.tool ?? "tool"}:${part.state?.time?.start ?? index}`
}

/** 32-bit FNV-1a: enough to notice a content-only edit without storing the patch. */
function hash(value: string): string {
  let result = 0x811c9dc5
  for (let i = 0; i < value.length; i++) {
    result ^= value.charCodeAt(i)
    result = Math.imul(result, 0x01000193)
  }
  return (result >>> 0).toString(16)
}

function diffFingerprint(diff: SessionProgressSnapshot["diff"]): string | undefined {
  if (!diff || diff.length === 0) return undefined
  return diff
    .map((file) => {
      const content = file.patch !== undefined ? `patch:${hash(file.patch)}` : "no-patch"
      return `${file.file ?? ""}:${file.additions ?? 0}:${file.deletions ?? 0}:${content}`
    })
    .sort()
    .join("|")
}

function todoFingerprint(todos: SessionProgressSnapshot["todos"]): string | undefined {
  if (!todos || todos.length === 0) return undefined
  return todos.map((todo) => `${todo.content ?? ""}:${todo.status ?? ""}`).join("|")
}

/**
 * Feed snapshots of every active session on each UI tick. The detector emits
 * one view per session, already classified.
 */
export class SessionProgressSource {
  private readonly cursors = new Map<string, Cursor>()

  constructor(readonly detector: ProgressDetector) {}

  update(snapshots: ReadonlyArray<SessionProgressSnapshot>, now: number): AgentProgressView[] {
    const seen = new Set<string>()

    for (const snapshot of snapshots) {
      seen.add(snapshot.id)
      const cursor = this.cursorFor(snapshot.id)
      this.register(snapshot, now)
      this.observeWait(snapshot, cursor, now)
      this.observeTools(snapshot, cursor, now)
      this.observeDiff(snapshot, cursor, now)
      this.observeTodos(snapshot, cursor, now)
    }

    for (const id of [...this.cursors.keys()]) {
      if (seen.has(id)) continue
      this.cursors.delete(id)
      this.detector.remove(id)
    }

    return this.detector.views(now)
  }

  private cursorFor(id: string): Cursor {
    const existing = this.cursors.get(id)
    if (existing) return existing
    const cursor: Cursor = { running: new Set(), completed: new Set() }
    this.cursors.set(id, cursor)
    return cursor
  }

  /**
   * Seed the record from the newest already-finished tool. A session opened
   * after five minutes of silence must look five minutes old, not fresh.
   */
  private register(snapshot: SessionProgressSnapshot, now: number): void {
    let latestEnd: number | undefined
    for (const message of snapshot.messages) {
      for (const part of snapshot.parts[message.id] ?? []) {
        const end = part.state?.time?.end
        if (typeof end === "number" && (latestEnd === undefined || end > latestEnd)) latestEnd = end
      }
    }
    this.detector.register(snapshot.id, {
      label: snapshot.label,
      teamID: snapshot.teamID,
      at: latestEnd ?? now,
    })
  }

  private observeWait(snapshot: SessionProgressSnapshot, cursor: Cursor, now: number): void {
    const reason =
      (snapshot.permissions ?? 0) > 0 ? ("permission" as const) : (snapshot.questions ?? 0) > 0 ? ("question" as const) : undefined
    if (reason !== undefined) {
      if (cursor.waiting !== reason) this.detector.markWaiting(snapshot.id, reason)
      cursor.waiting = reason
      return
    }
    if (cursor.waiting !== undefined) {
      this.detector.clearWaiting(snapshot.id, now)
      cursor.waiting = undefined
    }
  }

  private observeTools(snapshot: SessionProgressSnapshot, cursor: Cursor, now: number): void {
    for (const message of snapshot.messages) {
      const parts = snapshot.parts[message.id] ?? []
      for (let index = 0; index < parts.length; index++) {
        const part = parts[index]!
        if (part.type !== "tool") continue
        const id = partID(part, index, message.id)
        const status = part.state?.status
        if (status === "running") {
          if (!cursor.running.has(id)) {
            cursor.running.add(id)
            this.detector.beginTool(snapshot.id, toolSignature(part), part.state?.time?.start ?? now)
          } else {
            this.detector.heartbeat(snapshot.id, now)
          }
          continue
        }
        if (cursor.completed.has(id)) continue
        const wasRunning = cursor.running.delete(id)
        cursor.completed.add(id)
        if (status === "completed" || status === "error" || status === "timed_out") {
          const ok = isSuccess(part)
          const end = part.state?.time?.end ?? now
          // A call observed only after it finished was never counted by
          // beginTool. Replay its signature so an already-spinning loop is
          // recognised on the first snapshot, not only after the tab opens.
          if (!wasRunning && ok) this.detector.mark(snapshot.id, "tool", toolSignature(part), end)
          this.detector.endTool(snapshot.id, ok, end)
        }
      }
    }
  }

  private observeDiff(snapshot: SessionProgressSnapshot, cursor: Cursor, now: number): void {
    const fingerprint = diffFingerprint(snapshot.diff)
    if (fingerprint === cursor.diff) return
    cursor.diff = fingerprint
    if (fingerprint !== undefined) this.detector.markGitChange(snapshot.id, fingerprint, now)
  }

  private observeTodos(snapshot: SessionProgressSnapshot, cursor: Cursor, now: number): void {
    const fingerprint = todoFingerprint(snapshot.todos)
    if (fingerprint === cursor.todo) return
    cursor.todo = fingerprint
    if (fingerprint !== undefined) this.detector.mark(snapshot.id, "status", `todos:${fingerprint}`, now)
  }
}
