import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { IndexingConfig, toIndexingConfigInput } from "@nocowboy/indexing/config"
import { NoCowboyConfig } from "../../src/nocowboy/config/config"
import { cleanReindexNotice, legacyVectorDirectory } from "../../src/nocowboy/vector-store-migration"

const src = path.resolve(import.meta.dir, "../../src")

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? files(full) : [full]
  })
}

describe("LanceDB removal", () => {
  test("no LanceDB or DataMigration modules remain in src", () => {
    const all = files(src)
    const forbidden = all.filter((file) => /(^|\/)(lancedb|data-migration)(\.|$)/.test(file.replaceAll("\\", "/")))

    expect(forbidden).toEqual([])
  })

  test("no live references to the removed symbols remain in src", () => {
    const matches = files(src)
      .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
      .flatMap((file) => {
        const text = readFileSync(file, "utf8")
        return /\b(LanceDBRuntime|DataMigration)\b/.test(text) ? [path.relative(src, file)] : []
      })

    expect(matches).toEqual([])
  })

  test("indexing defaults to the SQLite vector store", () => {
    expect(toIndexingConfigInput(undefined).vectorStoreProvider).toBe("sqlite")
    expect(IndexingConfig.safeParse({ vectorStore: "sqlite" }).success).toBe(true)

    const legacy = NoCowboyConfig.retireLanceDBConfig(
      { indexing: { vectorStore: "lancedb", lancedb: { directory: "/tmp/old" } } },
      "test",
    )
    expect(legacy.indexing).toEqual({ vectorStore: "sqlite" })
    expect(IndexingConfig.safeParse(legacy.indexing).success).toBe(true)
  })
})

describe("legacy vector detection", () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  test("reports a clean-reindex reason when only old LanceDB vectors exist", () => {
    const root = mkdtempSync(path.join(tmpdir(), "legacy-vectors-"))
    dirs.push(root)
    mkdirSync(legacyVectorDirectory(root), { recursive: true })
    writeFileSync(path.join(legacyVectorDirectory(root), "fragment.lance"), "old")

    const notice = cleanReindexNotice({ root, sqlitePath: "/project/.nocowboy/vectors.db", sqliteVectors: 0 })

    expect(notice).toContain("Legacy LanceDB vectors")
    expect(notice).toContain("rebuilt from source into SQLite")
    expect(notice).toContain("left untouched")
  })

  test("stays quiet when the SQLite store already has vectors or no legacy data exists", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "legacy-vectors-"))
    const legacy = mkdtempSync(path.join(tmpdir(), "legacy-vectors-"))
    dirs.push(empty, legacy)
    mkdirSync(legacyVectorDirectory(legacy), { recursive: true })
    writeFileSync(path.join(legacyVectorDirectory(legacy), "fragment.lance"), "old")

    expect(cleanReindexNotice({ root: empty, sqlitePath: "x", sqliteVectors: 0 })).toBeUndefined()
    expect(cleanReindexNotice({ root: legacy, sqlitePath: "x", sqliteVectors: 1 })).toBeUndefined()
  })
})
