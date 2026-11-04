import { describe, expect, test } from "bun:test"
import {
  balanceAmount,
  balanceColorOf,
  findBalanceDescriptor,
  findBalanceProvider,
  fetchBalance,
  fetchBalanceDetails,
  balanceErrorText,
  getBalanceColor,
  clearBalanceCache,
  getBalanceProviders,
  getPeakPricing,
} from "../../src/nocowboy/provider-balance"
import type { Provider } from "@nocowboy/sdk/v2"

describe("provider-balance", () => {
  describe("getBalanceColor", () => {
    test("returns success for high balance", () => {
      expect(getBalanceColor(100)).toBe("success")
      expect(getBalanceColor(10.01)).toBe("success")
    })

    test("returns warning for medium balance", () => {
      expect(getBalanceColor(10)).toBe("warning")
      expect(getBalanceColor(5)).toBe("warning")
      expect(getBalanceColor(3)).toBe("warning")
    })

    test("returns error for low balance", () => {
      expect(getBalanceColor(2.99)).toBe("error")
      expect(getBalanceColor(0)).toBe("error")
      expect(getBalanceColor(-1)).toBe("error")
    })

    test("uses custom thresholds", () => {
      expect(getBalanceColor(5, { warning: 3, error: 1 })).toBe("success")
      expect(getBalanceColor(2, { warning: 3, error: 1 })).toBe("warning")
      expect(getBalanceColor(0.5, { warning: 3, error: 1 })).toBe("error")
    })

    test("handles exact boundary values", () => {
      // > warning → success
      expect(getBalanceColor(10.01)).toBe("success")
      // >= error → warning (when balance is between warning and error)
      expect(getBalanceColor(10)).toBe("warning")
      expect(getBalanceColor(3)).toBe("warning")
      // < error → error
      expect(getBalanceColor(2.99)).toBe("error")
    })
  })

  describe("findBalanceDescriptor", () => {
    test("finds deepseek by provider ID", () => {
      const desc = findBalanceDescriptor("deepseek", "deepseek-v4-flash")
      expect(desc).not.toBeNull()
      expect(desc!.id).toBe("deepseek")
      expect(desc!.label).toBe("DeepSeek")
    })

    test("finds deepseek by model name", () => {
      // When a different provider ID hosts a deepseek model
      const desc = findBalanceDescriptor("custom-provider", "deepseek-v4-pro")
      expect(desc).not.toBeNull()
      expect(desc!.id).toBe("deepseek")
    })

    test("finds kimi by provider ID", () => {
      expect(findBalanceDescriptor("kimi", "")).not.toBeNull()
      expect(findBalanceDescriptor("moonshotai", "")).not.toBeNull()
      expect(findBalanceDescriptor("moonshotai-cn", "")).not.toBeNull()
    })

    test("finds kimi by model name", () => {
      const desc = findBalanceDescriptor("custom", "kimi-k2-thinking")
      expect(desc).not.toBeNull()
      expect(desc!.id).toBe("kimi")

      const desc2 = findBalanceDescriptor("custom", "moonshot-v1")
      expect(desc2).not.toBeNull()
      expect(desc2!.id).toBe("kimi")
    })

    test("returns null for unknown providers", () => {
      expect(findBalanceDescriptor("openai", "gpt-4")).toBeNull()
      expect(findBalanceDescriptor("unknown", "unknown-model")).toBeNull()
    })
  })

  describe("findBalanceProvider", () => {
    const providers: Partial<Provider>[] = [
      {
        id: "deepseek",
        name: "DeepSeek",
        key: "sk-ds-12345",
        options: {},
      },
      {
        id: "openai",
        name: "OpenAI",
        key: "sk-oa-67890",
        options: {},
      },
    ] as Provider[]

    test("finds direct balance provider", () => {
      const found = findBalanceProvider(providers as Provider[], "deepseek", "deepseek-v4-flash")
      expect(found).not.toBeNull()
      expect(found!.providerID).toBe("deepseek")
      expect(found!.apiKey).toBe("sk-ds-12345")
    })

    test("returns null for non-balance provider", () => {
      const found = findBalanceProvider(providers as Provider[], "openai", "gpt-4")
      expect(found).toBeNull()
    })

    test("returns null when no providers match", () => {
      const found = findBalanceProvider([] as Provider[], "deepseek", "deepseek-v4-flash")
      expect(found).toBeNull()
    })

    test("returns null when provider has no API key", () => {
      const noKeyProviders = [
        { id: "deepseek", name: "DeepSeek", options: {} },
      ] as Provider[]
      const found = findBalanceProvider(noKeyProviders, "deepseek", "deepseek-v4-flash")
      expect(found).toBeNull()
    })
  })

  describe("registry", () => {
    test("has DeepSeek, Kimi and OpenRouter registered", () => {
      const providers = getBalanceProviders()
      const ids = providers.map((p) => p.id)
      expect(ids).toContain("deepseek")
      expect(ids).toContain("kimi")
      expect(ids).toContain("openrouter")
    })

    test("clearBalanceCache does not throw", () => {
      expect(() => clearBalanceCache()).not.toThrow()
    })
  })

  describe("peak pricing", () => {
    function utcDate(hour: number): Date {
      return new Date(Date.UTC(2026, 6, 16, hour, 0, 0))
    }

    test("off-peak hours return multiplier 1", () => {
      // 05:00 UTC — between peak windows
      const info = getPeakPricing(utcDate(5))
      expect(info.isPeak).toBe(false)
      expect(info.multiplier).toBe(1)
      expect(info.label).toBe("×1 normal")
    })

    test("peak hour 01:00 UTC returns multiplier 2", () => {
      const info = getPeakPricing(utcDate(1))
      expect(info.isPeak).toBe(true)
      expect(info.multiplier).toBe(2)
      expect(info.label).toBe("×2 peak")
    })

    test("peak hour 07:00 UTC returns multiplier 2", () => {
      const info = getPeakPricing(utcDate(7))
      expect(info.isPeak).toBe(true)
      expect(info.multiplier).toBe(2)
    })

    test("boundary 04:00 UTC — end of first peak window", () => {
      // 04:00 is the END of window 1 (01-04), so NOT peak
      const info = getPeakPricing(utcDate(4))
      expect(info.isPeak).toBe(false)
    })

    test("boundary 06:00 UTC — start of second peak window", () => {
      const info = getPeakPricing(utcDate(6))
      expect(info.isPeak).toBe(true)
    })

    test("secondsUntilChange during off-peak", () => {
      // 05:30 UTC — 30 min until next peak at 06:00
      const d = new Date(Date.UTC(2026, 6, 16, 5, 30, 0))
      const info = getPeakPricing(d)
      expect(info.isPeak).toBe(false)
      expect(info.secondsUntilChange).toBe(30 * 60)
    })

    test("secondsUntilChange during peak", () => {
      // 02:00 UTC — 2h until peak ends at 04:00
      const d = new Date(Date.UTC(2026, 6, 16, 2, 0, 0))
      const info = getPeakPricing(d)
      expect(info.isPeak).toBe(true)
      expect(info.secondsUntilChange).toBe(2 * 3600)
    })
  })

  describe("openrouter", () => {
    test("a direct provider id beats a model-name match", () => {
      const desc = findBalanceDescriptor("openrouter", "deepseek/deepseek-chat")
      expect(desc).not.toBeNull()
      expect(desc!.id).toBe("openrouter")
    })

    test("the direct provider id match is case-insensitive", () => {
      const desc = findBalanceDescriptor("OpenRouter", "deepseek/deepseek-chat")
      expect(desc).not.toBeNull()
      expect(desc!.id).toBe("openrouter")
    })

    test("model-name fallback still works for unknown providers", () => {
      expect(findBalanceDescriptor("custom-provider", "deepseek-v4-pro")?.id).toBe("deepseek")
    })

    test("fetchBalance computes credits minus usage", async () => {
      const original = globalThis.fetch
      let calledURL = ""
      globalThis.fetch = (async (url: string | URL | Request) => {
        calledURL = String(url)
        return new Response(JSON.stringify({ data: { total_credits: 25, total_usage: 7.5 } }), { status: 200 })
      }) as unknown as typeof fetch
      try {
        clearBalanceCache()
        const value = await fetchBalance("openrouter", "sk-or-test-key-0001")
        expect(value).toEqual({ status: "ok", amount: 17.5 })
        expect(calledURL).toBe("https://openrouter.ai/api/v1/credits")
      } finally {
        globalThis.fetch = original
      }
    })

    test("fetchBalance returns unknown (not 0) when the credit response is an error", async () => {
      const original = globalThis.fetch
      globalThis.fetch = (async () => new Response("nope", { status: 401 })) as unknown as typeof fetch
      try {
        clearBalanceCache()
        const value = await fetchBalance("openrouter", "sk-or-test-key-0002")
        expect(value.status).toBe("unknown")
        // A failed lookup is not a fake zero.
        expect(value).not.toEqual({ status: "ok", amount: 0 })
      } finally {
        globalThis.fetch = original
      }
    })

    test("fetchBalance is unknown without an API key or a balance provider", async () => {
      clearBalanceCache()
      expect((await fetchBalance("openrouter", "")).status).toBe("unknown")
      expect((await fetchBalance("openai", "sk-x")).status).toBe("unknown")
    })

    test("balanceColorOf mutes an unknown/absent balance instead of painting it red", () => {
      expect(balanceColorOf({ status: "ok", amount: 100 })).toBe("success")
      expect(balanceColorOf({ status: "ok", amount: 0 })).toBe("error")
      expect(balanceColorOf({ status: "unknown", reason: "network" })).toBeUndefined()
      expect(balanceColorOf(undefined)).toBeUndefined()
    })

    test("balanceAmount is the number only for an ok balance", () => {
      expect(balanceAmount({ status: "ok", amount: 5 })).toBe(5)
      expect(balanceAmount({ status: "unknown", reason: "x" })).toBeUndefined()
      expect(balanceAmount(undefined)).toBeUndefined()
    })
  })

  describe("provider port integration", () => {
    test("a custom baseURL flows through the port into the fetch URL (no tls override by default)", async () => {
      const original = globalThis.fetch
      let calledURL = ""
      let calledInit: { tls?: unknown } | undefined
      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        calledURL = String(url)
        calledInit = init as { tls?: unknown }
        return new Response(JSON.stringify({ balance_infos: [{ currency: "USD", total_balance: "12.5" }] }), {
          status: 200,
        })
      }) as unknown as typeof fetch
      try {
        clearBalanceCache()
        const value = await fetchBalance("deepseek", "sk-ds-test-0001", "https://custom.deepseek.example/v1")
        expect(value).toEqual({ status: "ok", amount: 12.5 })
        expect(calledURL).toBe("https://custom.deepseek.example/v1/user/balance")
        // AC4: the default transport carries no tls override at the fetch boundary.
        expect(calledInit?.tls).toBeUndefined()
      } finally {
        globalThis.fetch = original
      }
    })

    test("NOCOWBOY_INSECURE_TLS opt-in attaches rejectUnauthorized:false at the fetch", async () => {
      const original = globalThis.fetch
      const previous = process.env.NOCOWBOY_INSECURE_TLS
      let calledInit: { tls?: unknown } | undefined
      globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        calledInit = init as { tls?: unknown }
        return new Response(JSON.stringify({ data: { available_balance: 7 } }), { status: 200 })
      }) as unknown as typeof fetch
      try {
        process.env.NOCOWBOY_INSECURE_TLS = "1"
        clearBalanceCache()
        const value = await fetchBalance("kimi", "sk-kimi-test-0001")
        expect(value).toEqual({ status: "ok", amount: 7 })
        expect(calledInit?.tls).toEqual({ rejectUnauthorized: false })
      } finally {
        globalThis.fetch = original
        if (previous === undefined) delete process.env.NOCOWBOY_INSECURE_TLS
        else process.env.NOCOWBOY_INSECURE_TLS = previous
      }
    })
  })
})

describe("provider balance details", () => {
  test("deepseek reports granted/topped-up split and rate-limit headers", async () => {
    const original = globalThis.fetch
    globalThis.fetch = (async (url: string | URL | Request) => {
      if (String(url).includes("/v1/models")) {
        return new Response("{}", {
          status: 200,
          headers: {
            "x-ratelimit-limit-requests": "100",
            "x-ratelimit-remaining-requests": "80",
            "x-ratelimit-limit-tokens": "1000000",
            "x-ratelimit-remaining-tokens": "900000",
          },
        })
      }
      return new Response(
        JSON.stringify({
          balance_infos: [
            { currency: "USD", total_balance: "18.30", granted_balance: "2.00", topped_up_balance: "16.30" },
          ],
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch
    try {
      clearBalanceCache()
      const value = await fetchBalanceDetails("deepseek", "sk-ds-stats-0001", undefined, { withStats: true })
      expect(value).toMatchObject({
        status: "ok",
        amount: 18.3,
        currency: "USD",
        stats: {
          granted: 2,
          toppedUp: 16.3,
          rateLimit: { requestsPerMinute: 100, requestsRemaining: 80, tokensPerMinute: 1_000_000 },
        },
      })
    } finally {
      globalThis.fetch = original
    }
  })

  test("openrouter merges /key usage statistics with /credits balance", async () => {
    const original = globalThis.fetch
    globalThis.fetch = (async (url: string | URL | Request) => {
      if (String(url).endsWith("/key")) {
        return new Response(
          JSON.stringify({
            data: {
              usage: 7.5,
              usage_daily: 0.5,
              usage_weekly: 2,
              usage_monthly: 5,
              limit: 20,
              limit_remaining: 12.5,
              is_free_tier: false,
            },
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ data: { total_credits: 25, total_usage: 7.5 } }), { status: 200 })
    }) as unknown as typeof fetch
    try {
      clearBalanceCache()
      const value = await fetchBalanceDetails("openrouter", "sk-or-stats-0001", undefined, { withStats: true })
      expect(value).toMatchObject({
        status: "ok",
        amount: 17.5,
        currency: "USD",
        stats: {
          totalSpent: 7.5,
          dailySpend: 0.5,
          weeklySpend: 2,
          monthlySpend: 5,
          limitRemaining: 12.5,
          limitTotal: 20,
        },
      })
    } finally {
      globalThis.fetch = original
    }
  })

  test("maps HTTP failures to localized error codes", async () => {
    const original = globalThis.fetch
    try {
      globalThis.fetch = (async () => new Response("", { status: 401 })) as unknown as typeof fetch
      clearBalanceCache()
      const unauthorized = await fetchBalanceDetails("openrouter", "sk-or-401-0001")
      expect(unauthorized).toMatchObject({ status: "unknown", code: "unauthorized" })
      expect(balanceErrorText(unauthorized)).toBe("Неверный API ключ")

      globalThis.fetch = (async () => new Response("", { status: 429 })) as unknown as typeof fetch
      clearBalanceCache()
      const limited = await fetchBalanceDetails("openrouter", "sk-or-429-0001")
      expect(limited).toMatchObject({ status: "unknown", code: "rate_limited" })
      expect(balanceErrorText(limited)).toBe("Превышен лимит запросов")
    } finally {
      globalThis.fetch = original
    }
  })

  test("a provider without a balance API is unsupported, not an HTTP error", async () => {
    clearBalanceCache()
    const value = await fetchBalanceDetails("openai", "sk-openai-0001")
    expect(value).toMatchObject({ status: "unknown", code: "unsupported" })
    expect(balanceErrorText(value)).toBe("Баланс недоступен через API")
  })

  test("a malformed granted balance is omitted instead of leaking NaN", async () => {
    const original = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          balance_infos: [{ currency: "USD", total_balance: "18.30", granted_balance: "not-a-number" }],
        }),
        { status: 200 },
      )) as unknown as typeof fetch
    try {
      clearBalanceCache()
      const value = await fetchBalanceDetails("deepseek", "sk-ds-nan-0001")
      expect(value).toMatchObject({ status: "ok", amount: 18.3 })
      if (value.status === "ok") expect(value.stats?.granted).toBeUndefined()
    } finally {
      globalThis.fetch = original
    }
  })

  test("kimi reports CNY when the China host is configured", async () => {
    const original = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ data: { available_balance: 49.58, voucher_balance: 46.58, cash_balance: 3 } }),
        { status: 200 },
      )) as unknown as typeof fetch
    try {
      clearBalanceCache()
      const value = await fetchBalanceDetails("kimi", "sk-kimi-cny-0001", "https://api.moonshot.cn")
      expect(value).toMatchObject({
        status: "ok",
        amount: 49.58,
        currency: "CNY",
        stats: { granted: 46.58, toppedUp: 3 },
      })
    } finally {
      globalThis.fetch = original
    }
  })

  test("an explicit currency hint survives a proxy base URL", async () => {
    const original = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ data: { available_balance: 49.58 } }), { status: 200 })) as unknown as typeof fetch
    try {
      clearBalanceCache()
      const value = await fetchBalanceDetails("kimi", "sk-kimi-proxy-0001", "https://proxy.example", {
        currency: "CNY",
      })
      expect(value).toMatchObject({ status: "ok", currency: "CNY" })
    } finally {
      globalThis.fetch = original
    }
  })

  test("a missing key never reaches the network", async () => {
    clearBalanceCache()
    const value = await fetchBalanceDetails("deepseek", "")
    expect(value).toMatchObject({ status: "unknown", code: "no_key" })
  })
})
