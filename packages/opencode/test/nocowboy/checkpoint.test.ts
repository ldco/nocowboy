// A tool call must leave a durable trail before it runs: a process death between
// start and finish is exactly the case a checkpoint exists for (ADR-017). These
// tests pin the storage contract the recovery path relies on.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { sql } from "@/storage/db"
import { Database } from "@/storage/db"
import * as Checkpoint from "@/session/checkpoint"
import type { MessageID, SessionID } from "@/session/schema"

const sessionID = "ses_checkpoint_test" as SessionID
const messageID = "msg_checkpoint_test" as MessageID

beforeAll(() => {
  // The checkpoint table references the session, and this test is about the
  // checkpoint rows, not session creation: run it without the foreign key.
  Database.use((db) => db.run(sql`PRAGMA foreign_keys = OFF`))
})

afterAll(() => {
  Database.use((db) => db.run(sql`PRAGMA foreign_keys = ON`))
})

function clear() {
  Database.use((db) => db.run(sql`DELETE FROM run_checkpoint`))
}

describe("run checkpoint", () => {
  test("a started call is an orphan until it finishes", () => {
    clear()
    Checkpoint.start({ id: "call_a", sessionID, messageID, tool: "bash", args: { command: "rm -rf x" } })
    const orphans = Checkpoint.orphans(sessionID)
    expect(orphans).toHaveLength(1)
    expect(orphans[0]?.tool).toBe("bash")
    expect(orphans[0]?.state).toBe("started")
    expect(orphans[0]?.args).toEqual({ command: "rm -rf x" })
    expect(orphans[0]?.argsDigest).toHaveLength(64)
  })

  test("finish clears the orphan, so a completed call never resurrects", () => {
    clear()
    Checkpoint.start({ id: "call_b", sessionID, messageID, tool: "read", args: { filePath: "a" } })
    Checkpoint.finish("call_b")
    expect(Checkpoint.orphans(sessionID)).toHaveLength(0)
    expect(Checkpoint.byId("call_b")?.state).toBe("completed")
  })

  test("only a started row survives a restart: the completed one is not resurrected", () => {
    clear()
    Checkpoint.start({ id: "call_done", sessionID, messageID, tool: "bash", args: {} })
    Checkpoint.finish("call_done")
    Checkpoint.start({ id: "call_dead", sessionID, messageID, tool: "bash", args: { command: "make test" } })
    const orphans = Checkpoint.orphans(sessionID)
    expect(orphans.map((row) => row.id)).toEqual(["call_dead"])
    expect(orphans[0]?.args).toEqual({ command: "make test" })
  })

  test("a repeated id overwrites its own row instead of duplicating it", () => {
    clear()
    Checkpoint.start({ id: "call_c", sessionID, messageID, tool: "bash", args: { command: "one" } })
    Checkpoint.start({ id: "call_c", sessionID, messageID, tool: "bash", args: { command: "two" } })
    const orphans = Checkpoint.orphans(sessionID)
    expect(orphans).toHaveLength(1)
    expect(orphans[0]?.args).toEqual({ command: "two" })
  })

  test("abandonOrphans settles every started row of the session", () => {
    clear()
    Checkpoint.start({ id: "call_e", sessionID, messageID, tool: "bash", args: {} })
    Checkpoint.start({ id: "call_f", sessionID, messageID, tool: "read", args: {} })
    expect(Checkpoint.abandonOrphans(sessionID)).toBe(2)
    expect(Checkpoint.orphans(sessionID)).toHaveLength(0)
  })

  test("a finished call is not finished twice", () => {
    clear()
    Checkpoint.start({ id: "call_g", sessionID, messageID, tool: "bash", args: {} })
    Checkpoint.finish("call_g")
    Checkpoint.finish("call_g")
    expect(Checkpoint.byId("call_g")?.state).toBe("completed")
  })
})
