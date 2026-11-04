/**
 * Local seven-day balance history.
 *
 * None of the supported providers expose a historical usage endpoint, so the
 * dashboard records one snapshot per provider per day. Cumulative-spend
 * snapshots (OpenRouter) yield a real daily-spend series; balance-only
 * providers yield a balance series that still shows the trend without
 * pretending that a top-up was negative spend.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { Global } from "@nocowboy/core/global"
import { Flock } from "@nocowboy/core/util/flock"
import { averageDailySpend, spendSeries, type HistoryPoint } from "./provider-balance-dashboard"

export type BalanceHistoryStore = {
  version: 1
  providers: Record<string, HistoryPoint[]>
}

export const HISTORY_DAYS = 14

/** File used by the TUI. Overridable so tests never touch the real state dir. */
export function historyFile(): string {
  return process.env.NOCOWBOY_BALANCE_HISTORY ?? path.join(Global.Path.state, "balance-history.json")
}

/** `YYYY-MM-DD` in UTC — provider usage windows are reported in UTC. */
export function historyDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

export function emptyHistory(): BalanceHistoryStore {
  return { version: 1, providers: {} }
}

/**
 * Insert or replace one day's snapshot. Replacing (rather than appending per
 * refresh) keeps the file small and makes the latest read of the day win.
 */
export function upsertHistory(
  store: BalanceHistoryStore,
  providerID: string,
  point: HistoryPoint,
): BalanceHistoryStore {
  const providers = { ...store.providers }
  const existing = providers[providerID] ?? []
  providers[providerID] = [...existing.filter((item) => item.day !== point.day), point].sort((a, b) =>
    a.day.localeCompare(b.day),
  )
  return { version: 1, providers }
}

/** Drop snapshots older than `days` (default {@link HISTORY_DAYS}). */
export function pruneHistory(
  store: BalanceHistoryStore,
  now: Date = new Date(),
  days = HISTORY_DAYS,
): BalanceHistoryStore {
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10)
  const providers: Record<string, HistoryPoint[]> = {}
  for (const [id, points] of Object.entries(store.providers)) {
    const kept = points.filter((point) => point.day >= cutoff)
    if (kept.length > 0) providers[id] = kept
  }
  return { version: 1, providers }
}

function parseStore(raw: string): BalanceHistoryStore {
  try {
    const data = JSON.parse(raw) as Partial<BalanceHistoryStore>
    if (data?.version !== 1 || typeof data.providers !== "object" || data.providers === null) return emptyHistory()
    return { version: 1, providers: data.providers as Record<string, HistoryPoint[]> }
  } catch {
    return emptyHistory()
  }
}

export async function readHistoryStore(file = historyFile()): Promise<BalanceHistoryStore> {
  try {
    return parseStore(await readFile(file, "utf8"))
  } catch {
    return emptyHistory()
  }
}

async function writeHistoryStore(store: BalanceHistoryStore, file = historyFile()): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  await writeFile(tmp, JSON.stringify(store, null, 2), "utf8")
  await rename(tmp, file)
}

/** Persist a whole store in one write (the refresh loop batches all providers). */
export async function saveHistoryStore(store: BalanceHistoryStore, file = historyFile()): Promise<void> {
  await writeHistoryStore(store, file)
}

export type HistorySnapshot = {
  providerID: string
  point: HistoryPoint
}

/**
 * Merge several provider snapshots in one locked read-modify-write.
 *
 * Two TUI instances (or a manual refresh racing a second window) used to read
 * the same store, write their own provider, and drop the other one. The lock
 * serializes the whole cycle, so every provider's point survives.
 */
export async function recordHistoryBatch(
  snapshots: readonly HistorySnapshot[],
  file = historyFile(),
  now: Date = new Date(),
): Promise<BalanceHistoryStore> {
  if (snapshots.length === 0) return readHistoryStore(file)
  return Flock.withLock(`balance-history:${file}`, async () => {
    let store = await readHistoryStore(file)
    for (const { providerID, point } of snapshots) {
      store = upsertHistory(store, providerID, point)
    }
    store = pruneHistory(store, now)
    await writeHistoryStore(store, file)
    return store
  })
}

export async function recordHistory(
  providerID: string,
  point: HistoryPoint,
  file = historyFile(),
  now: Date = new Date(),
): Promise<void> {
  await recordHistoryBatch([{ providerID, point }], file, now)
}

/** Snapshot points for one provider, oldest first, within the requested window. */
export function historyPoints(
  store: BalanceHistoryStore,
  providerID: string,
  days = 7,
  now: Date = new Date(),
): HistoryPoint[] {
  const cutoff = new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10)
  return (store.providers[providerID] ?? [])
    .filter((point) => point.day >= cutoff)
    .sort((a, b) => a.day.localeCompare(b.day))
}

/**
 * Best-effort daily burn rate from local history:
 *  - average daily spend across providers that report cumulative spend;
 *  - otherwise the average daily balance drop (ignoring days where a top-up
 *    made the balance grow).
 */
export function historicalDailyBurn(
  store: BalanceHistoryStore,
  providerIDs: readonly string[],
  days = 7,
  now: Date = new Date(),
): number | undefined {
  const spends: Array<{ day: string; spend: number }> = []
  const drops: Array<{ day: string; spend: number }> = []

  for (const id of providerIDs) {
    const points = historyPoints(store, id, days, now)
    spends.push(...spendSeries(points))
    for (let index = 1; index < points.length; index++) {
      const previous = points[index - 1]!
      const current = points[index]!
      const drop = previous.amount - current.amount
      if (drop > 0) drops.push({ day: current.day, spend: drop })
    }
  }

  return averageDailySpend(spends) ?? averageDailySpend(drops)
}
