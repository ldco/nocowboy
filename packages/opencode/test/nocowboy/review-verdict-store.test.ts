/**
 * Review verdicts in the product database.
 *
 * A previous attempt stored the verdict in `.nocowboy/review/status.json`; that
 * directory is gitignored, so the file was local and invisible in diffs — a
 * second source of truth next to SQLite. These tests pin the database contract.
 */
import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { latest, record, rejected } from "@/nocowboy/review/store"
import { verdictBlockers } from "@/nocowboy/review/gate"

const files: string[] = []
function tempDb(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nc-review-"))
  files.push(dir)
  return path.join(dir, "review.db")
}

afterEach(() => {
  for (const dir of files.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  delete process.env.NOCOWBOY_REVIEW_DB
})

describe("review verdict store", () => {
  test("records a verdict and reads it back", () => {
    process.env.NOCOWBOY_REVIEW_DB = tempDb()
    record({ feature: "item", verdict: "rejected", findings: ["P0 one", "P1 two"], reviewer: "reviewer" })
    const found = latest("item")
    expect(found?.verdict).toBe("rejected")
    expect(found?.findings).toEqual(["P0 one", "P1 two"])
    expect(found?.reviewer).toBe("reviewer")
  })

  test("updates the current row and keeps history", () => {
    process.env.NOCOWBOY_REVIEW_DB = tempDb()
    record({ feature: "item", verdict: "rejected", findings: ["P0"] })
    record({ feature: "item", verdict: "pending-review" })
    expect(latest("item")?.verdict).toBe("pending-review")
    expect(latest("item")?.findings).toEqual([])
  })

  test("lists only open rejections", () => {
    process.env.NOCOWBOY_REVIEW_DB = tempDb()
    record({ feature: "a", verdict: "rejected", findings: ["x"] })
    record({ feature: "b", verdict: "approved" })
    record({ feature: "c", verdict: "pending-review" })
    expect(rejected().map((row) => row.feature)).toEqual(["a"])
  })

  test("a missing database reads as no verdict and is not created", () => {
    const file = tempDb()
    process.env.NOCOWBOY_REVIEW_DB = file
    expect(latest("nope")).toBeUndefined()
    expect(rejected()).toEqual([])
    expect(fs.existsSync(file)).toBe(false)
  })
})

describe("verdictBlockers", () => {
  test("no open rejections means no blocker", () => {
    expect(verdictBlockers([])).toEqual([])
  })

  test("a rejection lists its findings", () => {
    const blockers = verdictBlockers([{ feature: "item", findings: ["P0 a", "P1 b"] }])
    expect(blockers).toHaveLength(1)
    expect(blockers[0]).toContain("item: REJECTED")
    expect(blockers[0]).toContain("P0 a")
    expect(blockers[0]).toContain("P1 b")
  })
})
