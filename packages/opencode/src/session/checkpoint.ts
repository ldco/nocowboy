/**
 * Durable checkpoint of a tool call, so a process death is a resume point and
 * not a hole in the evidence (ADR-017).
 *
 * A tool runs inside the product process. SIGKILL, a kernel OOM, or a human kill
 * between `start` and `finish` leaves the persisted part `running` with no way
 * to tell what the call was doing. This module records the call before it runs
 * and marks it done after, in the same SQLite database as the session, so the
 * row survives the process. An orphan `started` row is the evidence of a death
 * mid-call; recovery reads it and offers the tool and its arguments instead of a
 * dead end.
 *
 * Writes are synchronous on purpose: the checkpoint must land before the tool
 * starts, and one row insert is microseconds.
 */
import { and, eq } from "../storage/db"
import { Database } from "../storage/db"
import { RunCheckpointTable } from "./session.sql"
import type { MessageID, PartID, SessionID } from "./schema"

export type CheckpointState = "started" | "completed" | "abandoned"

export interface CheckpointInput {
  /** Stable id of the call: the AI SDK toolCallId, which is also the part id. */
  id: string
  sessionID: SessionID
  messageID: MessageID
  partID?: PartID
  tool: string
  args?: unknown
  directory?: string
  worktree?: string
  runID?: string
}

export interface CheckpointRecord extends CheckpointInput {
  state: CheckpointState
  argsDigest?: string
  timeCreated: number
  timeUpdated: number
}

/** Stable digest of the arguments: equality across restarts, no secrets in logs. */
export function argsDigest(args: unknown): string {
  const hasher = new Bun.CryptoHasher("sha256")
  hasher.update(JSON.stringify(args ?? null))
  return hasher.digest("hex")
}

function toRecord(row: typeof RunCheckpointTable.$inferSelect): CheckpointRecord {
  return {
    id: row.id,
    sessionID: row.session_id as SessionID,
    messageID: row.message_id as MessageID,
    partID: (row.part_id ?? undefined) as PartID | undefined,
    tool: row.tool,
    args: row.args ?? undefined,
    argsDigest: row.args_digest ?? undefined,
    directory: row.directory ?? undefined,
    worktree: row.worktree ?? undefined,
    runID: row.run_id ?? undefined,
    state: row.state as CheckpointState,
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
  }
}

/** Record a call before it runs. A repeated id overwrites its own row. */
export function start(input: CheckpointInput): void {
  const digest = argsDigest(input.args)
  Database.use((db) =>
    db
      .insert(RunCheckpointTable)
      .values({
        id: input.id,
        session_id: input.sessionID,
        message_id: input.messageID,
        part_id: input.partID ?? null,
        tool: input.tool,
        args_digest: digest,
        args: (input.args ?? null) as never,
        directory: input.directory ?? null,
        worktree: input.worktree ?? null,
        run_id: input.runID ?? null,
        state: "started",
      })
      .onConflictDoUpdate({
        target: RunCheckpointTable.id,
        set: {
          tool: input.tool,
          args_digest: digest,
          args: (input.args ?? null) as never,
          directory: input.directory ?? null,
          worktree: input.worktree ?? null,
          run_id: input.runID ?? null,
          state: "started",
          time_updated: Date.now(),
        },
      })
      .run(),
  )
}

/** Mark a call finished. Called on every exit path except a process death. */
export function finish(id: string, state: Exclude<CheckpointState, "started"> = "completed"): void {
  Database.use((db) =>
    db
      .update(RunCheckpointTable)
      .set({ state, time_updated: Date.now() })
      .where(and(eq(RunCheckpointTable.id, id), eq(RunCheckpointTable.state, "started")))
      .run(),
  )
}

/** Rows still `started` for a session: calls whose process is gone. */
export function orphans(sessionID: SessionID): CheckpointRecord[] {
  const rows = Database.use((db) =>
    db
      .select()
      .from(RunCheckpointTable)
      .where(and(eq(RunCheckpointTable.session_id, sessionID), eq(RunCheckpointTable.state, "started")))
      .all(),
  )
  return rows.map(toRecord)
}

/** One row by id, or undefined. */
export function byId(id: string): CheckpointRecord | undefined {
  const row = Database.use((db) => db.select().from(RunCheckpointTable).where(eq(RunCheckpointTable.id, id)).get())
  return row ? toRecord(row) : undefined
}

/** Mark every orphan of a session abandoned, e.g. after recovery consumed them. */
export function abandonOrphans(sessionID: SessionID): number {
  const rows = orphans(sessionID)
  for (const row of rows) finish(row.id, "abandoned")
  return rows.length
}
