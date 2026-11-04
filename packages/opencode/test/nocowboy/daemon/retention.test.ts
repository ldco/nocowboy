import { describe, expect, test } from "bun:test"
import path from "node:path"
import { Database as BunDatabase } from "bun:sqlite"
import { Retention } from "../../../src/storage/retention"
import { tmpdir } from "../../fixture/fixture"

function schema(db: BunDatabase) {
  db.run("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL)")
  db.run("CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL)")
  db.run("CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL)")
}

const CUTOFF = 10_000

function seeded(db: BunDatabase) {
  db.run(
    "INSERT INTO message (id, session_id, time_created, data) VALUES ('m-old', 's1', 1000, ?), ('m-new', 's1', 20000, ?)",
    ["x".repeat(500), "y".repeat(100)],
  )
  db.run(
    "INSERT INTO part (id, message_id, session_id, time_created, data) VALUES ('p-old', 'm-old', 's1', 1000, ?), ('p-new', 'm-new', 's1', 20000, ?)",
    ["p".repeat(2000), "q".repeat(50)],
  )
  db.run(
    "INSERT INTO session_message (id, session_id, time_created, data) VALUES ('sm-old', 's1', 1000, ?), ('sm-new', 's1', 20000, ?)",
    ["s".repeat(300), "t".repeat(20)],
  )
}

describe("D5 — dev DB retention", () => {
  test("plan reports old messages, parts and session_messages without deleting them", () => {
    const db = new BunDatabase(":memory:")
    try {
      schema(db)
      seeded(db)

      const plan = Retention.plan(db, CUTOFF)

      expect(plan.messages).toEqual({ count: 1, bytes: 500 })
      expect(plan.parts).toEqual({ count: 1, bytes: 2000 })
      expect(plan.sessionMessages).toEqual({ count: 1, bytes: 300 })

      // Dry run: nothing was deleted.
      expect((db.query("SELECT COUNT(*) AS n FROM message").get() as { n: number }).n).toBe(2)
      expect((db.query("SELECT COUNT(*) AS n FROM part").get() as { n: number }).n).toBe(2)
      expect((db.query("SELECT COUNT(*) AS n FROM session_message").get() as { n: number }).n).toBe(2)
    } finally {
      db.close()
    }
  })

  test("prune removes only rows older than the cutoff and leaves newer rows intact", () => {
    const db = new BunDatabase(":memory:")
    try {
      schema(db)
      seeded(db)

      const deleted = Retention.prune(db, CUTOFF)

      expect(deleted).toEqual({ messages: 1, parts: 1, sessionMessages: 1 })
      expect(db.query("SELECT id FROM message").all()).toEqual([{ id: "m-new" }])
      expect(db.query("SELECT id FROM part").all()).toEqual([{ id: "p-new" }])
      expect(db.query("SELECT id FROM session_message").all()).toEqual([{ id: "sm-new" }])
    } finally {
      db.close()
    }
  })

  test("dry-run reports real before bytes and an after estimate, then VACUUM shrinks the file", async () => {
    await using tmp = await tmpdir()
    const file = path.join(tmp.path, "prune.db")
    const db = new BunDatabase(file)
    try {
      schema(db)
      const insert = db.prepare(
        "INSERT INTO message (id, session_id, time_created, data) VALUES (?, 's1', ?, ?)",
      )
      const tx = db.transaction(() => {
        for (let index = 0; index < 2_000; index++) {
          insert.run(`m-${index}`, 1_000, "z".repeat(2_000))
        }
        insert.run("m-keep", 20_000, "keep")
      })
      tx()

      const plan = Retention.plan(db, CUTOFF, file)
      expect(plan.messages.count).toBe(2_000)
      expect(plan.beforeBytes).toBeGreaterThan(0)
      expect(plan.afterBytes).toBeLessThan(plan.beforeBytes)

      const before = Retention.fileBytes(file)
      const deleted = Retention.prune(db, CUTOFF)
      Retention.vacuum(db)
      const after = Retention.fileBytes(file)

      expect(deleted.messages).toBe(2_000)
      expect((db.query("SELECT COUNT(*) AS n FROM message").get() as { n: number }).n).toBe(1)
      expect(after).toBeLessThan(before)
    } finally {
      db.close()
    }
  }, 20_000)

  test("cutoffFromDays maps days to a timestamp", () => {
    const now = 10 * 24 * 60 * 60 * 1000
    expect(Retention.cutoffFromDays(10, now)).toBe(0)
    expect(Retention.cutoffFromDays(0, now)).toBe(now)
  })
})
