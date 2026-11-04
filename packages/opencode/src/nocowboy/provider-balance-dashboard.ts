/**
 * Pure model for the provider balance dashboard.
 *
 * The TUI dialog is deliberately thin: it collects the configured providers,
 * calls the balance API, and renders this module's output. Everything that can
 * be reasoned about without SolidJS or a terminal — which providers belong in
 * the list, how totals add up, how "5 минут назад" is pluralized — lives here
 * and is covered by unit tests.
 */

import {
  findBalanceDescriptor,
  getBalanceColor,
  getBalanceProviders,
  type BalanceColor,
  type BalanceDetails,
  type BalanceStats,
  type BalanceThresholds,
} from "./provider-balance"

export type DashboardProviderSource = {
  id: string
  name?: string
  key?: string
  options?: { baseURL?: string; baseUrl?: string }
}

export type DashboardCatalogEntry = {
  id: string
  name: string
}

export type DashboardPlanInput = {
  /** Providers that have credentials (the Info tab's provider list). */
  configured: readonly DashboardProviderSource[]
  /** Provider ids reported as connected by `/provider`. */
  connected: readonly string[]
  /** The full provider catalog, used to name disconnected balance providers. */
  catalog: readonly DashboardCatalogEntry[]
  /** Provider ids the user hid in Settings. Case-insensitive. */
  hidden?: readonly string[]
}

export type DashboardProvider = {
  id: string
  name: string
  connected: boolean
  /** A registered balance adapter exists for this provider. */
  supported: boolean
  /** Registry id of the adapter that serves this provider (e.g. "kimi"). */
  adapterID?: string
  /** Currency hint for APIs that do not report one (Kimi region). */
  currency?: string
  apiKey?: string
  baseURL?: string
}

export type DashboardEntry = DashboardProvider & {
  balance?: BalanceDetails
  /** Epoch milliseconds of the last successful fetch. */
  updatedAt?: number
  loading?: boolean
}

export type DashboardTotals = {
  /** Sum of readable USD balances. Other currencies are never converted. */
  available: number
  /** Balances the provider reported in a non-USD currency. */
  otherCurrencies: Array<{ currency: string; amount: number }>
  dailySpend?: number
  weeklySpend?: number
  monthlySpend?: number
  /** Provider with the highest cumulative spend, when reported. */
  mostUsed?: { id: string; name: string; spent: number }
  /** Balance divided by the current daily burn rate. */
  projectedDays?: number
}

export type DashboardStatus = "ok" | "error" | "unsupported" | "disconnected" | "loading"

function lower(value: string): string {
  return value.toLowerCase()
}

function nameOf(id: string, configured: ReadonlyMap<string, DashboardProviderSource>, catalog: ReadonlyMap<string, string>): string {
  return configured.get(id)?.name ?? catalog.get(id) ?? id
}

/**
 * Build the provider list shown in the dashboard.
 *
 * Rules:
 *  - every configured/connected provider appears;
 *  - every provider with a balance adapter appears even when disconnected, so
 *    the row can say "не подключен" instead of silently vanishing;
 *  - providers hidden in Settings are removed;
 *  - supported providers sort first, then connected ones, then by name.
 */
export function buildProviderPlan(input: DashboardPlanInput): DashboardProvider[] {
  const hidden = new Set((input.hidden ?? []).map(lower))
  const configured = new Map(input.configured.map((p) => [lower(p.id), p]))
  const catalog = new Map(input.catalog.map((p) => [lower(p.id), p.name]))
  const connected = new Set(input.connected.map(lower))
  const entries = new Map<string, DashboardProvider>()

  const add = (id: string, connectedFlag: boolean) => {
    const key = lower(id)
    if (hidden.has(key)) return
    const source = configured.get(key)
    // Resolve through the adapter registry so provider aliases (moonshotai →
    // kimi) are recognized and get the adapter id used for the API call.
    const adapter = findBalanceDescriptor(id, "")
    const baseURL = source?.options?.baseURL ?? source?.options?.baseUrl
    // Only the provider id and API host decide the region: a display name is
    // user-defined and "Team CN Proxy" must not silently switch Kimi to CNY.
    const region = `${id} ${baseURL ?? ""}`.toLowerCase()
    const china = /(^|[^a-z])(cn|china)([^a-z]|$)/.test(region)
    entries.set(key, {
      id: source?.id ?? id,
      name: nameOf(key, configured, catalog),
      connected: connectedFlag || Boolean(source?.key),
      supported: adapter !== null,
      ...(adapter ? { adapterID: adapter.id } : {}),
      ...(adapter?.id === "kimi" && china ? { currency: "CNY" } : {}),
      ...(source?.key ? { apiKey: source.key } : {}),
      ...(baseURL ? { baseURL } : {}),
    })
  }

  for (const provider of input.configured) add(provider.id, true)
  for (const id of input.connected) add(id, true)
  for (const descriptor of getBalanceProviders()) add(descriptor.id, false)

  return [...entries.values()].sort((a, b) => {
    if (a.supported !== b.supported) return a.supported ? -1 : 1
    if (a.connected !== b.connected) return a.connected ? -1 : 1
    return a.name.localeCompare(b.name)
  })
}

/** UI status for one row. */
export function dashboardStatus(entry: DashboardEntry): DashboardStatus {
  if (entry.loading) return "loading"
  if (!entry.connected) return "disconnected"
  if (!entry.supported) return "unsupported"
  if (!entry.balance) return "loading"
  return entry.balance.status === "ok" ? "ok" : "error"
}

/** Theme color for a row, or undefined for muted statuses. */
export function dashboardColor(
  entry: DashboardEntry,
  thresholds?: BalanceThresholds,
): BalanceColor | undefined {
  if (dashboardStatus(entry) !== "ok" || entry.balance?.status !== "ok") return undefined
  return getBalanceColor(entry.balance.amount, thresholds)
}

function addTo(map: Map<string, number>, currency: string, amount: number): void {
  map.set(currency, (map.get(currency) ?? 0) + amount)
}

/**
 * Aggregate the rows into the footer summary.
 *
 * `dailyBurn` overrides the provider-reported daily spend (used when the
 * seven-day history has a better estimate). Non-USD currencies stay separate:
 * summing CNY and USD would invent an exchange rate we do not have.
 */
export function summarize(entries: readonly DashboardEntry[], dailyBurn?: number): DashboardTotals {
  const byCurrency = new Map<string, number>()
  let dailySpend: number | undefined
  let weeklySpend: number | undefined
  let monthlySpend: number | undefined
  let mostUsed: DashboardTotals["mostUsed"]

  for (const entry of entries) {
    if (entry.balance?.status !== "ok") continue
    addTo(byCurrency, entry.balance.currency || "USD", entry.balance.amount)
    const stats: BalanceStats | undefined = entry.balance.stats
    if (!stats) continue
    if (typeof stats.dailySpend === "number") dailySpend = (dailySpend ?? 0) + stats.dailySpend
    if (typeof stats.weeklySpend === "number") weeklySpend = (weeklySpend ?? 0) + stats.weeklySpend
    if (typeof stats.monthlySpend === "number") monthlySpend = (monthlySpend ?? 0) + stats.monthlySpend
    if (typeof stats.totalSpent === "number" && (!mostUsed || stats.totalSpent > mostUsed.spent)) {
      mostUsed = { id: entry.id, name: entry.name, spent: stats.totalSpent }
    }
  }

  const available = byCurrency.get("USD") ?? 0
  const otherCurrencies = [...byCurrency.entries()]
    .filter(([currency]) => currency !== "USD")
    .map(([currency, amount]) => ({ currency, amount }))

  const burn = typeof dailyBurn === "number" && dailyBurn > 0 ? dailyBurn : dailySpend
  const projectedDays =
    typeof burn === "number" && burn > 0 && available > 0
      ? Math.round((available / burn) * 10) / 10
      : undefined

  return { available, otherCurrencies, dailySpend, weeklySpend, monthlySpend, mostUsed, projectedDays }
}

/** Shape of one locally recorded daily snapshot. */
export type HistoryPoint = {
  day: string
  amount: number
  currency: string
  /** Cumulative spend reported at snapshot time, when available. */
  spent?: number
}

/**
 * Daily spend series built from locally recorded cumulative-spend snapshots.
 *
 * Only providers that report a cumulative figure (OpenRouter) can produce this
 * without mistaking a top-up for negative spend. Missing days stay absent rather
 * than being rendered as a fake zero.
 */
export function spendSeries(points: readonly HistoryPoint[]): Array<{ day: string; spend: number }> {
  const sorted = [...points].sort((a, b) => a.day.localeCompare(b.day))
  const result: Array<{ day: string; spend: number }> = []
  for (let index = 1; index < sorted.length; index++) {
    const previous = sorted[index - 1]!
    const current = sorted[index]!
    if (typeof previous.spent !== "number" || typeof current.spent !== "number") continue
    const spend = Math.round((current.spent - previous.spent) * 100) / 100
    if (spend >= 0) result.push({ day: current.day, spend })
  }
  return result
}

/** Average daily spend from a spend series; undefined when there is no signal. */
export function averageDailySpend(series: readonly { day: string; spend: number }[]): number | undefined {
  if (series.length === 0) return undefined
  const total = series.reduce((sum, point) => sum + point.spend, 0)
  const average = total / series.length
  return average > 0 ? Math.round(average * 100) / 100 : undefined
}

function plural(count: number, forms: readonly [string, string, string]): string {
  const mod10 = count % 10
  const mod100 = count % 100
  if (mod10 === 1 && mod100 !== 11) return forms[0]
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1]
  return forms[2]
}

/** Russian relative timestamp for "обновл. 2 мин назад". */
export function formatAgo(timestamp: number | undefined, now = Date.now()): string {
  if (!timestamp) return "нет данных"
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000))
  if (seconds < 10) return "только что"
  if (seconds < 60) return `${seconds} ${plural(seconds, ["секунду", "секунды", "секунд"])} назад`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} ${plural(minutes, ["минуту", "минуты", "минут"])} назад`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} ${plural(hours, ["час", "часа", "часов"])} назад`
  const days = Math.floor(hours / 24)
  return `${days} ${plural(days, ["день", "дня", "дней"])} назад`
}
