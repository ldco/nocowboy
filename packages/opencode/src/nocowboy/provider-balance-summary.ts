import type { DashboardEntry, DashboardTotals } from "./provider-balance-dashboard"

function addTo(map: Map<string, number>, currency: string, amount: number): void {
  map.set(currency, (map.get(currency) ?? 0) + amount)
}

type SpendAccumulator = {
  byCurrency: Map<string, number>
  dailySpend?: number
  weeklySpend?: number
  monthlySpend?: number
  mostUsed?: DashboardTotals["mostUsed"]
}

function addStat(current: number | undefined, value: unknown): number | undefined {
  return typeof value === "number" ? (current ?? 0) + value : current
}

function accumulateEntry(acc: SpendAccumulator, entry: DashboardEntry): void {
  if (entry.balance?.status !== "ok") return
  addTo(acc.byCurrency, entry.balance.currency || "USD", entry.balance.amount)
  const stats = entry.balance.stats
  if (!stats) return
  acc.dailySpend = addStat(acc.dailySpend, stats.dailySpend)
  acc.weeklySpend = addStat(acc.weeklySpend, stats.weeklySpend)
  acc.monthlySpend = addStat(acc.monthlySpend, stats.monthlySpend)
  if (typeof stats.totalSpent === "number" && (!acc.mostUsed || stats.totalSpent > acc.mostUsed.spent)) {
    acc.mostUsed = { id: entry.id, name: entry.name, spent: stats.totalSpent }
  }
}

/**
 * Aggregate the rows into the footer summary.
 *
 * `dailyBurn` overrides the provider-reported daily spend (used when the
 * seven-day history has a better estimate). Non-USD currencies stay separate:
 * summing CNY and USD would invent an exchange rate we do not have.
 */
export function summarize(entries: readonly DashboardEntry[], dailyBurn?: number): DashboardTotals {
  const acc: SpendAccumulator = { byCurrency: new Map() }
  for (const entry of entries) accumulateEntry(acc, entry)
  const available = acc.byCurrency.get("USD") ?? 0
  const otherCurrencies = [...acc.byCurrency.entries()]
    .filter(([currency]) => currency !== "USD")
    .map(([currency, amount]) => ({ currency, amount }))
  const burn = typeof dailyBurn === "number" && dailyBurn > 0 ? dailyBurn : acc.dailySpend
  const projectedDays =
    typeof burn === "number" && burn > 0 && available > 0
      ? Math.round((available / burn) * 10) / 10
      : undefined
  return {
    available,
    otherCurrencies,
    dailySpend: acc.dailySpend,
    weeklySpend: acc.weeklySpend,
    monthlySpend: acc.monthlySpend,
    mostUsed: acc.mostUsed,
    projectedDays,
  }
}
