import { describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  emptyHistory,
  historicalDailyBurn,
  historyDay,
  historyPoints,
  pruneHistory,
  readHistoryStore,
  recordHistory,
  recordHistoryBatch,
  saveHistoryStore,
  upsertHistory,
} from "../../src/nocowboy/provider-balance-history"

describe("balance history store", () => {
  test("upsert replaces the same day and keeps days sorted", () => {
    let store = emptyHistory()
    store = upsertHistory(store, "openrouter", { day: "2026-11-02", amount: 20, currency: "USD", spent: 10 })
    store = upsertHistory(store, "openrouter", { day: "2026-11-01", amount: 21, currency: "USD", spent: 9 })
    store = upsertHistory(store, "openrouter", { day: "2026-11-02", amount: 19, currency: "USD", spent: 11 })
    expect(store.providers.openrouter).toEqual([
      { day: "2026-11-01", amount: 21, currency: "USD", spent: 9 },
      { day: "2026-11-02", amount: 19, currency: "USD", spent: 11 },
    ])
  })

  test("prune drops snapshots outside the retention window", () => {
    const now = new Date(Date.UTC(2026, 10, 4))
    const store = upsertHistory(
      upsertHistory(emptyHistory(), "deepseek", { day: "2026-10-01", amount: 1, currency: "USD" }),
      "deepseek",
      { day: "2026-11-03", amount: 2, currency: "USD" },
    )
    expect(pruneHistory(store, now, 7).providers.deepseek).toEqual([
      { day: "2026-11-03", amount: 2, currency: "USD" },
    ])
  })

  test("historyPoints applies the requested day window", () => {
    let store = emptyHistory()
    for (const day of ["2026-10-20", "2026-11-01", "2026-11-02", "2026-11-03"]) {
      store = upsertHistory(store, "deepseek", { day, amount: 1, currency: "USD" })
    }
    const points = historyPoints(store, "deepseek", 7, new Date(Date.UTC(2026, 10, 4)))
    expect(points.map((point) => point.day)).toEqual(["2026-11-01", "2026-11-02", "2026-11-03"])
  })

  test("historicalDailyBurn prefers cumulative spend, then balance drops", () => {
    let spend = emptyHistory()
    spend = upsertHistory(spend, "openrouter", { day: "2026-11-02", amount: 20, currency: "USD", spent: 10 })
    spend = upsertHistory(spend, "openrouter", { day: "2026-11-03", amount: 18, currency: "USD", spent: 12 })
    expect(historicalDailyBurn(spend, ["openrouter"], 7, new Date(Date.UTC(2026, 10, 4)))).toBe(2)

    let drops = emptyHistory()
    drops = upsertHistory(drops, "deepseek", { day: "2026-11-02", amount: 10, currency: "USD" })
    drops = upsertHistory(drops, "deepseek", { day: "2026-11-03", amount: 8, currency: "USD" })
    expect(historicalDailyBurn(drops, ["deepseek"], 7, new Date(Date.UTC(2026, 10, 4)))).toBe(2)
  })

  test("historyDay is a UTC date", () => {
    expect(historyDay(new Date(Date.UTC(2026, 10, 4, 23, 59, 0)))).toBe("2026-11-04")
  })

  test("recordHistory persists and reads back through a real file", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nc-balance-history-"))
    const file = path.join(dir, "history.json")
    // recordHistory prunes against `now` (HISTORY_DAYS window). Deriving the day
    // from the same `now` we pass keeps this point "today" forever: the test
    // never rots as wall-clock time moves past a hard-coded date.
    const now = new Date(Date.UTC(2026, 10, 4, 12))
    const day = historyDay(now)
    try {
      await saveHistoryStore(emptyHistory(), file)
      await recordHistory("deepseek", { day, amount: 12.5, currency: "USD" }, file, now)
      const store = await readHistoryStore(file)
      expect(store.providers.deepseek).toEqual([{ day, amount: 12.5, currency: "USD" }])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("concurrent batches keep every provider's point", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nc-balance-history-"))
    const file = path.join(dir, "history.json")
    // Both batches share the same `now`, so neither point is pruned on write and
    // the test stays valid regardless of the real clock.
    const now = new Date(Date.UTC(2026, 10, 4, 12))
    const day = historyDay(now)
    try {
      await saveHistoryStore(emptyHistory(), file)
      await Promise.all([
        recordHistoryBatch([{ providerID: "deepseek", point: { day, amount: 1, currency: "USD" } }], file, now),
        recordHistoryBatch([{ providerID: "openrouter", point: { day, amount: 2, currency: "USD" } }], file, now),
      ])
      const store = await readHistoryStore(file)
      expect(store.providers.deepseek).toHaveLength(1)
      expect(store.providers.openrouter).toHaveLength(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("a corrupt history file is treated as empty instead of crashing the dashboard", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nc-balance-history-"))
    const file = path.join(dir, "history.json")
    try {
      await Bun.write(file, "{not json")
      expect(await readHistoryStore(file)).toEqual(emptyHistory())
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
