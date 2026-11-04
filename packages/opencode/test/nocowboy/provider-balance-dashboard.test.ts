import { describe, expect, test } from "bun:test"
import {
  averageDailySpend,
  buildProviderPlan,
  dashboardColor,
  dashboardStatus,
  formatAgo,
  spendSeries,
  summarize,
  type DashboardEntry,
  type HistoryPoint,
} from "../../src/nocowboy/provider-balance-dashboard"
import { okBalanceDetails } from "../../src/nocowboy/provider-balance"

function entry(overrides: Partial<DashboardEntry>): DashboardEntry {
  return {
    id: "deepseek",
    name: "DeepSeek",
    connected: true,
    supported: true,
    apiKey: "sk-x",
    ...overrides,
  }
}

describe("buildProviderPlan", () => {
  test("lists configured, connected and balance-capable providers without duplicates", () => {
    const plan = buildProviderPlan({
      configured: [{ id: "deepseek", name: "DeepSeek", key: "sk-ds" }],
      connected: ["deepseek", "openai"],
      catalog: [
        { id: "deepseek", name: "DeepSeek" },
        { id: "openai", name: "OpenAI" },
        { id: "openrouter", name: "OpenRouter" },
      ],
    })
    const ids = plan.map((item) => item.id)
    expect(ids).toContain("deepseek")
    expect(ids).toContain("openai")
    expect(ids).toContain("openrouter")
    expect(new Set(ids).size).toBe(ids.length)
  })

  test("marks a balance provider missing from the connected list as not connected", () => {
    const plan = buildProviderPlan({
      configured: [],
      connected: [],
      catalog: [{ id: "openrouter", name: "OpenRouter" }],
    })
    const openrouter = plan.find((item) => item.id === "openrouter")!
    expect(openrouter.connected).toBe(false)
    expect(openrouter.supported).toBe(true)
  })

  test("hides providers named in settings, case-insensitively", () => {
    const plan = buildProviderPlan({
      configured: [{ id: "deepseek", name: "DeepSeek", key: "sk-ds" }],
      connected: ["deepseek", "openrouter"],
      catalog: [],
      hidden: ["DeepSeek"],
    })
    expect(plan.map((item) => item.id)).not.toContain("deepseek")
    expect(plan.map((item) => item.id)).toContain("openrouter")
  })

  test("recognizes a China-region Kimi alias and hints CNY", () => {
    const plan = buildProviderPlan({
      configured: [{ id: "moonshotai-cn", name: "Moonshot CN", key: "sk-cn" }],
      connected: ["moonshotai-cn"],
      catalog: [],
    })
    const china = plan.find((item) => item.id === "moonshotai-cn")!
    expect(china.supported).toBe(true)
    expect(china.adapterID).toBe("kimi")
    expect(china.currency).toBe("CNY")
  })

  test("a user-defined display name does not force Kimi's currency", () => {
    const plan = buildProviderPlan({
      configured: [{ id: "kimi", name: "Team CN Proxy", key: "sk-kimi" }],
      connected: ["kimi"],
      catalog: [],
    })
    expect(plan.find((item) => item.id === "kimi")!.currency).toBeUndefined()
  })

  test("sorts supported and connected providers first", () => {
    const plan = buildProviderPlan({
      configured: [
        { id: "openai", name: "OpenAI", key: "sk-oa" },
        { id: "deepseek", name: "DeepSeek", key: "sk-ds" },
      ],
      connected: ["openai", "deepseek"],
      catalog: [],
    })
    expect(plan[0]!.id).toBe("deepseek")
  })
})

describe("dashboardStatus / dashboardColor", () => {
  test("a disconnected provider is disconnected even when it has an adapter", () => {
    expect(dashboardStatus(entry({ connected: false }))).toBe("disconnected")
  })

  test("a connected provider without an adapter is unsupported", () => {
    expect(dashboardStatus(entry({ supported: false }))).toBe("unsupported")
  })

  test("a failed balance is an error", () => {
    const errored = entry({ balance: { status: "unknown", reason: "x", code: "network" } })
    expect(dashboardStatus(errored)).toBe("error")
    expect(dashboardColor(errored)).toBeUndefined()
  })

  test("a healthy balance is colored by the configured thresholds", () => {
    const healthy = entry({ balance: okBalanceDetails(50) })
    expect(dashboardColor(healthy)).toBe("success")
  })
})

describe("summarize", () => {
  const entries: DashboardEntry[] = [
    entry({ id: "deepseek", name: "DeepSeek", balance: okBalanceDetails(18.3, "USD") }),
    entry({
      id: "openrouter",
      name: "OpenRouter",
      balance: okBalanceDetails(42.17, "USD", {
        totalSpent: 30,
        dailySpend: 1.5,
        weeklySpend: 9,
        monthlySpend: 20,
      }),
    }),
    entry({ id: "kimi", name: "Kimi", balance: okBalanceDetails(100, "CNY") }),
    entry({ id: "openai", name: "OpenAI", balance: { status: "unknown", reason: "x", code: "http" } }),
  ]

  test("sums USD balances and keeps other currencies separate", () => {
    const totals = summarize(entries)
    expect(totals.available).toBeCloseTo(60.47)
    expect(totals.otherCurrencies).toEqual([{ currency: "CNY", amount: 100 }])
  })

  test("sums reported spend windows and finds the most-used provider", () => {
    const totals = summarize(entries)
    expect(totals.dailySpend).toBe(1.5)
    expect(totals.weeklySpend).toBe(9)
    expect(totals.monthlySpend).toBe(20)
    expect(totals.mostUsed).toEqual({ id: "openrouter", name: "OpenRouter", spent: 30 })
  })

  test("projects days left from the daily burn and marks zero-balance as undefined", () => {
    expect(summarize(entries).projectedDays).toBe(40.3)
    const empty = summarize([entry({ balance: okBalanceDetails(0) })])
    expect(empty.projectedDays).toBeUndefined()
  })

  test("an explicit history burn overrides the provider report", () => {
    expect(summarize(entries, 3).projectedDays).toBe(20.2)
  })
})

describe("spend series", () => {
  const points: HistoryPoint[] = [
    { day: "2026-11-01", amount: 50, currency: "USD", spent: 10 },
    { day: "2026-11-02", amount: 49, currency: "USD", spent: 11 },
    { day: "2026-11-03", amount: 52, currency: "USD", spent: 11.5 },
  ]

  test("builds deltas from cumulative spend and ignores top-ups as negative spend", () => {
    expect(spendSeries(points)).toEqual([
      { day: "2026-11-02", spend: 1 },
      { day: "2026-11-03", spend: 0.5 },
    ])
  })

  test("average daily spend is undefined without data", () => {
    expect(averageDailySpend([])).toBeUndefined()
    expect(averageDailySpend([{ day: "2026-11-02", spend: 1 }])).toBe(1)
  })
})

describe("formatAgo", () => {
  const now = Date.UTC(2026, 10, 4, 12, 0, 0)

  test("pluralizes Russian units", () => {
    expect(formatAgo(now - 5_000, now)).toBe("только что")
    expect(formatAgo(now - 60_000, now)).toBe("1 минуту назад")
    expect(formatAgo(now - 120_000, now)).toBe("2 минуты назад")
    expect(formatAgo(now - 300_000, now)).toBe("5 минут назад")
    expect(formatAgo(now - 3_600_000, now)).toBe("1 час назад")
    expect(formatAgo(now - 7_200_000, now)).toBe("2 часа назад")
    expect(formatAgo(now - 86_400_000, now)).toBe("1 день назад")
    expect(formatAgo(now - 3 * 86_400_000, now)).toBe("3 дня назад")
  })

  test("missing timestamp says there is no data", () => {
    expect(formatAgo(undefined, now)).toBe("нет данных")
  })
})
