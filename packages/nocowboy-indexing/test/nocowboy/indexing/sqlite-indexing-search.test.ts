import { Database } from "bun:sqlite"
import { mkdtemp, mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import ignore from "ignore"
import { describe, expect, test } from "bun:test"
import { CacheManager } from "../../../src/indexing/cache-manager"
import { CodeIndexConfigManager } from "../../../src/indexing/config-manager"
import { DirectoryScanner } from "../../../src/indexing/processors/scanner"
import { CodeIndexSearchService } from "../../../src/indexing/search-service"
import { CodeIndexStateManager } from "../../../src/indexing/state-manager"
import { SqliteVectorStore } from "../../../src/indexing/vector-store/sqlite-vector-store"
import type { CodeBlock, ICodeParser, IEmbedder } from "../../../src/indexing/interfaces"

/** Deterministic keyword embedding: no network, stable ordering. */
const embedder: IEmbedder = {
  async createEmbeddings(texts: string[]) {
    return {
      embeddings: texts.map((text) => {
        const value = text.toLowerCase()
        return [value.includes("auth") ? 1 : 0.01, value.includes("database") ? 1 : 0.01, value.includes("style") ? 1 : 0.01]
      }),
    }
  },
  async validateConfiguration() {
    return { valid: true }
  },
  get embedderInfo() {
    return { name: "openai" as const }
  },
}

/** One block per file so the test asserts file-level ranking, not chunking. */
const parser: ICodeParser = {
  async parseFile(filePath, options): Promise<CodeBlock[]> {
    return [
      {
        file_path: filePath,
        identifier: null,
        type: "definition.function",
        start_line: 1,
        end_line: 1,
        content: options?.content ?? "",
        fileHash: options?.fileHash ?? "",
        segmentHash: `${filePath}:1:1`,
      },
    ]
  },
}

async function index(dir: string, cacheDir: string, store: SqliteVectorStore) {
  const cache = new CacheManager(cacheDir, dir)
  await cache.initialize()
  const scanner = new DirectoryScanner(embedder, store, parser, cache, ignore(), 1, 1)
  const result = await scanner.scanDirectory(dir)
  await cache.flush()
  return result
}

describe("SQLite indexing and semantic search", () => {
  test("indexes files into SQLite and returns semantically ranked results", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "sqlite-index-"))
    const cacheDir = await mkdtemp(path.join(tmpdir(), "sqlite-index-cache-"))
    await mkdir(path.join(dir, "src"), { recursive: true })
    await writeFile(path.join(dir, "src", "auth.ts"), "export const verifyToken = () => auth\n")
    await writeFile(path.join(dir, "src", "db.ts"), "export const pool = database connection\n")
    await writeFile(path.join(dir, "src", "style.ts"), "export const css = style sheet\n")

    const store = new SqliteVectorStore(new Database(":memory:"), "vectors_test", 3)
    await store.initialize()
    const scan = await index(dir, cacheDir, store)
    await store.markIndexingComplete()

    expect(scan.stats.processed).toBe(3)
    expect(await store.hasIndexedData()).toBe(true)

    const config = new CodeIndexConfigManager({
      enabled: true,
      embedderProvider: "openai",
      openAiKey: "sk-test",
      vectorStoreProvider: "sqlite",
      searchMinScore: 0.5,
      searchMaxResults: 5,
    })
    const state = new CodeIndexStateManager()
    state.setSystemState("Indexed")
    const search = new CodeIndexSearchService(config, state, embedder, store)

    const auth = await search.searchIndex("how does auth work")
    expect(auth.map((item) => item.payload?.filePath)).toEqual(["src/auth.ts"])
    expect(auth[0]?.payload?.codeChunk).toContain("verifyToken")

    const database = await search.searchIndex("database connection")
    expect(database.map((item) => item.payload?.filePath)).toEqual(["src/db.ts"])

    const prefixed = await search.searchIndex("style", "src")
    expect(prefixed.map((item) => item.payload?.filePath)).toEqual(["src/style.ts"])

    const outside = await search.searchIndex("auth", "missing")
    expect(outside).toEqual([])
  })

  test("re-embeds a changed file instead of leaving stale vectors", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "sqlite-index-"))
    const cacheDir = await mkdtemp(path.join(tmpdir(), "sqlite-index-cache-"))
    await mkdir(path.join(dir, "src"), { recursive: true })
    const file = path.join(dir, "src", "subject.ts")
    await writeFile(file, "export const auth = 1\n")

    const store = new SqliteVectorStore(new Database(":memory:"), "vectors_test", 3)
    await store.initialize()
    await index(dir, cacheDir, store)

    await writeFile(file, "export const database = 1\n")
    const scan = await index(dir, cacheDir, store)
    expect(scan.stats.processed).toBe(1)

    expect((await store.search([1, 0.01, 0.01], undefined, 0.5, 10)).map((item) => item.id)).toEqual([])
    expect((await store.search([0.01, 1, 0.01], undefined, 0.5, 10)).map((item) => item.payload?.filePath)).toEqual([
      "src/subject.ts",
    ])
  })
})
