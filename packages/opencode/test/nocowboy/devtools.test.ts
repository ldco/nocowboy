import { describe, expect, test } from "bun:test"
import { driver, isMutating, selectedQuery } from "../../src/nocowboy/tool/devtools"

describe("driver", () => {
  test("recognises postgres URLs", () => {
    expect(driver("postgres://u:p@h:5432/db")).toEqual({
      kind: "postgres",
      url: "postgres://u:p@h:5432/db",
    })
    expect(driver("postgresql://u:p@h/db")?.kind).toBe("postgres")
  })

  test("normalises mariadb to mysql", () => {
    const result = driver("mariadb://u:p@h/db")
    expect(result).toEqual({ kind: "mysql", url: "mysql://u:p@h/db" })
  })

  test("treats a plain path and file: URL as sqlite", () => {
    expect(driver("/tmp/app.db")).toEqual({ kind: "sqlite", file: "/tmp/app.db" })
    expect(driver("file:/tmp/app.db?mode=ro")).toEqual({ kind: "sqlite", file: "/tmp/app.db" })
  })

  test("an empty value is not a database", () => {
    expect(driver("   ")).toBeUndefined()
  })
})

describe("read-only guard", () => {
  test("refuses the usual mutating statements", () => {
    for (const sql of [
      "INSERT INTO t VALUES (1)",
      " update t set x = 1",
      "DELETE FROM t",
      "DROP TABLE t",
      "ALTER TABLE t ADD c int",
      "CREATE TABLE t (id int)",
      "TRUNCATE t",
      "GRANT SELECT ON t TO u",
    ]) {
      expect(isMutating(sql)).toBe(true)
    }
  })

  test("does not refuse reads", () => {
    for (const sql of ["SELECT 1", "WITH x AS (SELECT 1) SELECT * FROM x", "PRAGMA table_info(t)"]) {
      expect(isMutating(sql)).toBe(false)
    }
  })
})

describe("row limit", () => {
  test("wraps a SELECT that has no LIMIT", () => {
    expect(selectedQuery("SELECT * FROM users", 100)).toBe(
      "SELECT * FROM (SELECT * FROM users) AS _nocowboy_q LIMIT 100",
    )
  })

  test("keeps an explicit LIMIT", () => {
    expect(selectedQuery("SELECT * FROM users LIMIT 5", 100)).toBe("SELECT * FROM users LIMIT 5")
  })

  test("strips a trailing semicolon before wrapping", () => {
    expect(selectedQuery("SELECT * FROM users;", 10)).toBe(
      "SELECT * FROM (SELECT * FROM users) AS _nocowboy_q LIMIT 10",
    )
  })

  test("does not wrap a non-SELECT statement", () => {
    expect(selectedQuery("EXPLAIN SELECT 1", 100)).toBe("EXPLAIN SELECT 1")
  })
})

import { mysqlArgs, postgresArgs } from "../../src/nocowboy/tool/devtools"

describe("credentials stay out of argv", () => {
  test("postgres moves the password into PGPASSWORD", () => {
    const command = postgresArgs("postgres://alice:secret@db.local:5433/app?sslmode=require", "SELECT 1")
    expect(command.args).not.toContain("secret")
    expect(command.args).not.toContain("postgres://alice:secret@db.local:5433/app?sslmode=require")
    expect(command.env).toMatchObject({ PGPASSWORD: "secret", PGSSLMODE: "require" })
    expect(command.args).toContain("-h")
    expect(command.args).toContain("db.local")
    expect(command.args).toContain("-d")
    expect(command.args).toContain("app")
    expect(command.args).toContain("SELECT 1")
  })

  test("mysql moves the password into MYSQL_PWD", () => {
    const command = mysqlArgs("mysql://root:secret@localhost:3307/app", "SELECT 1")
    expect(command.args.join(" ")).not.toContain("secret")
    expect(command.env).toMatchObject({ MYSQL_PWD: "secret" })
    expect(command.args).toContain("localhost")
    expect(command.args).toContain("3307")
    expect(command.args).toContain("app")
    expect(command.args).toContain("SELECT 1")
  })
})

import { sqliteArgs } from "../../src/nocowboy/tool/devtools"

describe("sqlite read-only", () => {
  test("passes -readonly in the default mode and drops it only for a write", () => {
    expect(sqliteArgs("/tmp/app.db", "SELECT 1")).toContain("-readonly")
    expect(sqliteArgs("/tmp/app.db", "SELECT 1", true)).toContain("-readonly")
    expect(sqliteArgs("/tmp/app.db", "INSERT INTO t VALUES (1)", false)).not.toContain("-readonly")
  })
})
