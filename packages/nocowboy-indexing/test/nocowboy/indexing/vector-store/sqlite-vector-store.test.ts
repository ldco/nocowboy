import { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { SqliteVectorStore } from "../../../../src/indexing/vector-store/sqlite-vector-store"
import type { PointStruct } from "../../../../src/indexing/interfaces"

const point = (id: string, filePath: string, vector: number[]): PointStruct => ({
  id,
  vector,
  payload: {
    filePath,
    fileHash: `hash-${id}`,
    codeChunk: `chunk ${id}`,
    startLine: 1,
    endLine: 2,
  },
})

function createStore(table = "vectors_test", size = 3) {
  const db = new Database(":memory:")
  return { db, store: new SqliteVectorStore(db, table, size) }
}

describe("SqliteVectorStore", () => {
  test("initializes the vector and metadata tables once", async () => {
    const { store } = createStore()

    expect(await store.collectionExists()).toBe(false)
    expect(await store.initialize()).toBe(true)
    expect(await store.initialize()).toBe(false)
    expect(await store.collectionExists()).toBe(true)
    expect(await store.hasIndexedData()).toBe(false)
  })

  test("ranks cosine similarity, filters by score and honors the result limit", async () => {
    const { store } = createStore()
    await store.initialize()
    await store.upsertPoints([
      point("auth", "src/auth.ts", [1, 0, 0]),
      point("db", "src/db.ts", [0, 1, 0]),
      point("mixed", "src/mixed.ts", [0.7, 0.7, 0]),
    ])

    const results = await store.search([1, 0, 0], undefined, 0.5, 10)
    expect(results.map((item) => item.id)).toEqual(["auth", "mixed"])
    expect(results[0]?.score).toBeGreaterThan(results[1]?.score ?? 0)
    expect(results[0]?.payload?.filePath).toBe("src/auth.ts")

    const limited = await store.search([1, 0, 0], undefined, 0, 1)
    expect(limited.map((item) => item.id)).toEqual(["auth"])

    const filtered = await store.search([0, 1, 0], "src/db", 0.5, 10)
    expect(filtered.map((item) => item.id)).toEqual(["db"])
  })

  test("deletes points per file and clears the collection", async () => {
    const { store } = createStore()
    await store.initialize()
    await store.upsertPoints([
      point("a1", "src/a.ts", [1, 0, 0]),
      point("a2", "src/a.ts", [1, 0, 0]),
      point("b1", "src/b.ts", [0, 1, 0]),
    ])

    await store.deletePointsByFilePath("src/a.ts")
    expect((await store.search([1, 0, 0], undefined, 0.5, 10)).map((item) => item.id)).toEqual([])

    await store.deletePointsByMultipleFilePaths(["src/b.ts"])
    expect(await store.hasIndexedData()).toBe(false)

    await store.upsertPoints([point("c1", "src/c.ts", [0, 0, 1])])
    await store.markIndexingComplete()
    expect(await store.hasIndexedData()).toBe(true)

    await store.clearCollection()
    expect(await store.hasIndexedData()).toBe(false)
  })

  test("scopes rows per embedding model and drops the legacy unscoped table", async () => {
    const db = new Database(":memory:")
    const legacy = new SqliteVectorStore(db, "vectors", 3)
    await legacy.initialize()
    await legacy.upsertPoints([point("legacy", "src/legacy.ts", [1, 0, 0])])

    const first = new SqliteVectorStore(db, "vectors_model_a", 3)
    await first.initialize()

    const legacyRow = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'vectors'").get()
    expect(legacyRow).toBeNull()
    expect(await first.hasIndexedData()).toBe(false)

    await first.upsertPoints([point("a", "src/a.ts", [1, 0, 0])])
    const second = new SqliteVectorStore(db, "vectors_model_b", 3)
    await second.initialize()
    expect(await second.search([1, 0, 0], undefined, 0, 10)).toEqual([])
    expect((await first.search([1, 0, 0], undefined, 0, 10)).map((item) => item.id)).toEqual(["a"])
  })

  test("ignores payloads that cannot be rendered as search results", async () => {
    const { store } = createStore()
    await store.initialize()
    await store.upsertPoints([
      { id: "broken", vector: [1, 0, 0], payload: { filePath: "src/x.ts" } },
      point("ok", "src/ok.ts", [1, 0, 0]),
    ])

    expect((await store.search([1, 0, 0], undefined, 0, 10)).map((item) => item.id)).toEqual(["ok"])
  })
})
