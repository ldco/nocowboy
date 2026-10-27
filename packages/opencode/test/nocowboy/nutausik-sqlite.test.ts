import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openSqlite } from "../../../nutausik/src/backend/sqlite"

/**
 * The embedded NUTAUSIK server runs inside the compiled NoCowboy binary, so it
 * must work on `bun:sqlite` — not only on the `better-sqlite3` native module the
 * standalone package uses. This test runs under `bun test`, which makes the
 * adapter take the bun branch.
 */
describe("nutausik sqlite adapter", () => {
  test("uses bun:sqlite for CRUD and pragmas", () => {
    expect(globalThis.Bun).toBeDefined()
    const dir = mkdtempSync(join(tmpdir(), "nutausik-sqlite-"))
    const db = openSqlite(join(dir, "test.db"))
    try {
      db.pragma("journal_mode = WAL")
      db.pragma("foreign_keys = ON")
      db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT NOT NULL)")
      const inserted = db.prepare("INSERT INTO t (name) VALUES (?)").run("hello")
      expect(inserted.changes).toBe(1)
      expect(db.prepare("SELECT name FROM t WHERE id = ?").get(1)).toEqual({ name: "hello" })
      expect(db.prepare("SELECT name FROM t").all()).toEqual([{ name: "hello" }])
      expect(db.pragma("page_count")).toHaveLength(1)

      const tx = db.transaction(() => {
        db.prepare("INSERT INTO t (name) VALUES (?)").run("world")
        return "ok"
      })
      expect(tx()).toBe("ok")
      expect(db.prepare("SELECT COUNT(*) AS n FROM t").get()).toEqual({ n: 2 })
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
