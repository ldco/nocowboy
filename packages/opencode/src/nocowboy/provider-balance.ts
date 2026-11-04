// Shared balance-fetching module with in-memory cache
// Extracted from sidebar/context.tsx and subagent-footer.tsx to eliminate duplication.

import { appendFileSync } from "node:fs"
import { joinURL, requestInit, resolveProviderPort } from "./provider/port"

const BLOG = "/tmp/nocowboy-balance.log"

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type BalanceColor = "success" | "warning" | "error"

/**
 * The result of a balance lookup.
 *
 * A FAILED lookup is `unknown`, never a made-up `0`: zero is a real balance, so
 * returning it on failure would display "no funds" when we simply do not know
 * (network error, bad key, provider without a balance API).
 */
export type Balance = { status: "ok"; amount: number } | { status: "unknown"; reason: string }

/** Why a balance lookup failed. Drives the localized message in the UI. */
export type BalanceErrorCode =
  | "no_key"
  | "unauthorized"
  | "rate_limited"
  | "unsupported"
  | "network"
  | "parse"
  | "http"

/**
 * Optional usage statistics exposed by a provider's balance/usage endpoints.
 * Every field is optional because no two providers expose the same surface.
 */
export type BalanceStats = {
  /** Cumulative spend reported by the provider. */
  totalSpent?: number
  /** Unexpired promotional/granted credit remaining. */
  granted?: number
  /** Topped-up (paid) credit remaining. */
  toppedUp?: number
  /** Spend for the current UTC day/week/month, when the provider reports it. */
  dailySpend?: number
  weeklySpend?: number
  monthlySpend?: number
  /** Remaining credit on this API key, when the provider caps keys separately. */
  limitRemaining?: number
  /** The key's configured cap, when present. */
  limitTotal?: number
  /** Request/token rate limits, when the provider exposes them. */
  rateLimit?: {
    requestsPerMinute?: number
    requestsRemaining?: number
    tokensPerMinute?: number
    tokensRemaining?: number
    reset?: string
  }
  /** OpenRouter: the account has never purchased credits. */
  isFreeTier?: boolean
}

/**
 * Richer balance result used by the balance dashboard. `fetchBalance` keeps
 * returning the narrow {@link Balance} shape so existing surfaces and tests are
 * unaffected.
 */
export type BalanceDetails =
  | { status: "ok"; amount: number; currency: string; stats?: BalanceStats }
  | { status: "unknown"; reason: string; code: BalanceErrorCode }

/** Options for {@link fetchBalanceDetails}. */
export type BalanceFetchOptions = {
  /**
   * Also query secondary endpoints for usage/rate-limit data. Off by default so
   * the lightweight Info-tab readout performs exactly one request per provider.
   */
  withStats?: boolean
  /**
   * Currency hint for providers that do not report one (Kimi's region decides
   * between USD and CNY, and a proxy host can hide the region).
   */
  currency?: string
}

export function okBalance(amount: number): Balance {
  return { status: "ok", amount }
}

export function unknownBalance(reason: string): Balance {
  return { status: "unknown", reason }
}

export function okBalanceDetails(amount: number, currency = "USD", stats?: BalanceStats): BalanceDetails {
  return stats ? { status: "ok", amount, currency, stats } : { status: "ok", amount, currency }
}

export function unknownBalanceDetails(reason: string, code: BalanceErrorCode = "http"): BalanceDetails {
  return { status: "unknown", reason, code }
}

export interface BalanceThresholds {
  /** Below this amount → warning (yellow). Default: 10 */
  warning: number
  /** Below this amount → error (red). Default: 3 */
  error: number
}

/** A registered provider that supports balance API. */
export interface BalanceProviderDescriptor {
  /** Canonical provider id (e.g. "deepseek") */
  id: string
  /** Return true if this descriptor handles the given provider/model. */
  match: (providerID: string, modelID: string) => boolean
  /** Fetch the current balance. Returns `unknown` on failure — never a fake 0. */
  fetch: (apiKey: string, baseURL?: string, options?: BalanceFetchOptions) => Promise<BalanceDetails>
  /** Human-readable label shown in the UI. */
  label: string
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

const registry: BalanceProviderDescriptor[] = []

/** Register a provider that supports balance API. */
export function registerBalanceProvider(p: BalanceProviderDescriptor): void {
  const existing = registry.findIndex((x) => x.id === p.id)
  if (existing >= 0) registry[existing] = p
  else registry.push(p)
}

/** Get a readonly snapshot of the registry (for testing). */
export function getBalanceProviders(): readonly BalanceProviderDescriptor[] {
  return registry
}

// ---------------------------------------------------------------------------
// Built-in providers
// ---------------------------------------------------------------------------

function httpErrorCode(status: number): BalanceErrorCode {
  if (status === 401 || status === 403) return "unauthorized"
  if (status === 429) return "rate_limited"
  return "http"
}

function numericHeader(headers: Headers, name: string): number | undefined {
  const raw = headers.get(name)
  if (!raw) return undefined
  const value = Number.parseFloat(raw)
  return Number.isFinite(value) ? value : undefined
}

function deepseekRateLimits(headers: Headers): BalanceStats["rateLimit"] | undefined {
  const limits = {
    requestsPerMinute: numericHeader(headers, "x-ratelimit-limit-requests"),
    requestsRemaining: numericHeader(headers, "x-ratelimit-remaining-requests"),
    tokensPerMinute: numericHeader(headers, "x-ratelimit-limit-tokens"),
    tokensRemaining: numericHeader(headers, "x-ratelimit-remaining-tokens"),
    reset: headers.get("x-ratelimit-reset-tokens") ?? headers.get("x-ratelimit-reset-requests") ?? undefined,
  }
  return Object.values(limits).some((value) => value !== undefined) ? limits : undefined
}

registerBalanceProvider({
  id: "deepseek",
  match: (pid, mid) => pid === "deepseek" || mid.toLowerCase().includes("deepseek"),
  label: "DeepSeek",
  fetch: async (apiKey: string, baseURL?: string, options?: BalanceFetchOptions): Promise<BalanceDetails> => {
    try {
      const port = resolveProviderPort({ id: "deepseek", baseURL })
      // Rate-limit headers live on the models endpoint. Fetch it first so the
      // last (and legacy-observable) request is still /user/balance.
      let rateLimit: BalanceStats["rateLimit"]
      if (options?.withStats) {
        try {
          const modelsUrl = joinURL(port.transport.baseURL, "https://api.deepseek.com", "/v1/models")
          const models = await fetch(modelsUrl, requestInit(port, { Authorization: `Bearer ${apiKey}` }))
          if (models.ok) rateLimit = deepseekRateLimits(models.headers)
        } catch {
          // Rate limits are a bonus: a models-endpoint failure must not hide a
          // perfectly readable balance.
        }
      }
      const url = joinURL(port.transport.baseURL, "https://api.deepseek.com", "/user/balance")
      const res = await fetch(url, requestInit(port, { Authorization: `Bearer ${apiKey}` }))
      if (!res.ok) {
        appendFileSync(BLOG, `${new Date().toISOString()} DEEPSEEK status=${res.status}\n`)
        return unknownBalanceDetails(`HTTP ${res.status}`, httpErrorCode(res.status))
      }
      const raw = await res.text()
      appendFileSync(BLOG, `${new Date().toISOString()} DEEPSEEK raw=${raw.substring(0, 500)}\n`)
      const data = JSON.parse(raw) as {
        balance_infos?: Array<{
          currency: string
          total_balance: string
          granted_balance?: string
          topped_up_balance?: string
        }>
      }
      const infos = data.balance_infos ?? []
      const info = infos.find((b) => b.currency === "USD") ?? infos[0]
      if (!info) return unknownBalanceDetails("no balance in response", "parse")
      const amount = parseFloat(info.total_balance)
      if (!Number.isFinite(amount)) return unknownBalanceDetails("unparseable balance", "parse")
      const granted = info.granted_balance !== undefined ? parseFloat(info.granted_balance) : undefined
      const toppedUp = info.topped_up_balance !== undefined ? parseFloat(info.topped_up_balance) : undefined
      return okBalanceDetails(amount, info.currency, {
        granted: Number.isFinite(granted) ? granted : undefined,
        toppedUp: Number.isFinite(toppedUp) ? toppedUp : undefined,
        rateLimit,
      })
    } catch (e: any) {
      appendFileSync(BLOG, `${new Date().toISOString()} DEEPSEEK err=${e?.message}\n`)
      return unknownBalanceDetails(e?.message ?? "network error", "network")
    }
  },
})

registerBalanceProvider({
  id: "kimi",
  match: (pid, mid) => {
    const lower = pid.toLowerCase()
    return (
      lower === "kimi" ||
      lower === "moonshotai" ||
      lower === "moonshotai-cn" ||
      mid.toLowerCase().includes("kimi") ||
      mid.toLowerCase().includes("moonshot") ||
      mid.toLowerCase().includes("k2p")
    )
  },
  label: "Kimi",
  fetch: async (apiKey: string, baseURL?: string, options?: BalanceFetchOptions): Promise<BalanceDetails> => {
    try {
      const port = resolveProviderPort({ id: "kimi", baseURL })
      const url = joinURL(port.transport.baseURL, "https://api.moonshot.ai", "/v1/users/me/balance")
      const res = await fetch(url, requestInit(port, { Authorization: `Bearer ${apiKey}` }))
      if (!res.ok) {
        appendFileSync(BLOG, `${new Date().toISOString()} KIMI status=${res.status}\n`)
        return unknownBalanceDetails(`HTTP ${res.status}`, httpErrorCode(res.status))
      }
      const raw = await res.text()
      appendFileSync(BLOG, `${new Date().toISOString()} KIMI raw=${raw.substring(0, 500)}\n`)
      const data = JSON.parse(raw) as {
        data?: { available_balance?: number; voucher_balance?: number; cash_balance?: number }
      }
      const amount = data.data?.available_balance
      if (typeof amount !== "number" || !Number.isFinite(amount)) {
        return unknownBalanceDetails("no balance in response", "parse")
      }
      // Moonshot returns no currency field: the host decides it. The China
      // platform (api.moonshot.cn) bills in CNY, the international one in USD.
      // A configured provider id/name can override the host when a proxy hides
      // the region.
      const host = port.transport.baseURL ?? "https://api.moonshot.ai"
      const currency = options?.currency ?? (host.includes(".cn") ? "CNY" : "USD")
      const finite = (value: number | undefined) =>
        typeof value === "number" && Number.isFinite(value) ? value : undefined
      return okBalanceDetails(amount, currency, {
        granted: finite(data.data?.voucher_balance),
        toppedUp: finite(data.data?.cash_balance),
      })
    } catch (e: any) {
      appendFileSync(BLOG, `${new Date().toISOString()} KIMI err=${e?.message}\n`)
      return unknownBalanceDetails(e?.message ?? "network error", "network")
    }
  },
})

registerBalanceProvider({
  id: "openrouter",
  // OpenRouter is a router: the active provider must be openrouter regardless of
  // which upstream model (e.g. deepseek/*) is selected, so match on the provider
  // id only.
  match: (pid) => pid.toLowerCase() === "openrouter",
  label: "OpenRouter",
  fetch: async (apiKey: string, baseURL?: string, options?: BalanceFetchOptions): Promise<BalanceDetails> => {
    try {
      const port = resolveProviderPort({ id: "openrouter", baseURL })
      const base = port.transport.baseURL
      // The OpenAI-compatible base is https://openrouter.ai/api/v1; tolerate a
      // custom base that already points at the API root.
      const apiRoot = base
        ? base.endsWith("/api/v1") || base.endsWith("/v1")
          ? base
          : `${base}/api/v1`
        : "https://openrouter.ai/api/v1"
      const url = `${apiRoot}/credits`

      // Per-key usage lives on /key. Query it first so the balance read — the
      // request old callers observe — is still the last one made.
      let keyData:
        | {
            usage?: number
            usage_daily?: number
            usage_weekly?: number
            usage_monthly?: number
            limit?: number | null
            limit_remaining?: number | null
            is_free_tier?: boolean
          }
        | undefined
      if (options?.withStats) {
        try {
          const keyRes = await fetch(`${apiRoot}/key`, requestInit(port, { Authorization: `Bearer ${apiKey}` }))
          if (keyRes.ok) {
            const keyJSON = (await keyRes.json()) as { data?: typeof keyData }
            keyData = keyJSON.data
          }
        } catch {
          // Usage statistics are optional; credits still tell us the balance.
        }
      }

      const res = await fetch(url, requestInit(port, { Authorization: `Bearer ${apiKey}` }))
      if (!res.ok) {
        appendFileSync(BLOG, `${new Date().toISOString()} OPENROUTER status=${res.status}\n`)
        return unknownBalanceDetails(`HTTP ${res.status}`, httpErrorCode(res.status))
      }
      const raw = await res.text()
      appendFileSync(BLOG, `${new Date().toISOString()} OPENROUTER raw=${raw.substring(0, 500)}\n`)
      const data = JSON.parse(raw) as { data?: { total_credits?: number; total_usage?: number } }
      if (typeof data.data?.total_credits !== "number") {
        return unknownBalanceDetails("no credits in response", "parse")
      }
      const credits = data.data.total_credits
      const usage = typeof data.data?.total_usage === "number" ? data.data.total_usage : 0
      const stats: BalanceStats = {
        totalSpent: keyData?.usage ?? usage,
        dailySpend: keyData?.usage_daily,
        weeklySpend: keyData?.usage_weekly,
        monthlySpend: keyData?.usage_monthly,
        limitRemaining: keyData?.limit_remaining ?? undefined,
        limitTotal: keyData?.limit ?? undefined,
        isFreeTier: keyData?.is_free_tier,
      }
      const hasStats = Object.values(stats).some((value) => value !== undefined)
      return okBalanceDetails(Math.max(0, credits - usage), "USD", hasStats ? stats : undefined)
    } catch (e: any) {
      appendFileSync(BLOG, `${new Date().toISOString()} OPENROUTER err=${e?.message}\n`)
      return unknownBalanceDetails(e?.message ?? "network error", "network")
    }
  },
})

// ---------------------------------------------------------------------------
// Cache (in-memory, 5-minute TTL)
// ---------------------------------------------------------------------------
const cacheTTL = 5 * 60 * 1000 // 5 minutes

const balanceCache = new Map<string, { value: BalanceDetails; ts: number }>()

function cacheKey(providerID: string, apiKey: string, options?: BalanceFetchOptions): string {
  // Use providerID + first 8 chars of apiKey + stats mode for caching.
  return `${providerID}:${apiKey.slice(0, 8)}:${options?.withStats ? "stats" : "basic"}`
}

/** Read cached balance. Returns undefined if missing or expired. */
function cachedBalance(key: string): BalanceDetails | undefined {
  const entry = balanceCache.get(key)
  if (!entry) return undefined
  if (Date.now() - entry.ts > cacheTTL) {
    balanceCache.delete(key)
    return undefined
  }
  return entry.value
}

function setCachedBalance(key: string, value: BalanceDetails): void {
  balanceCache.set(key, { value, ts: Date.now() })
}

/**
 * Clear the entire balance cache (e.g. on provider change).
 */
export function clearBalanceCache(): void {
  balanceCache.clear()
}

// ---------------------------------------------------------------------------
// Peak pricing (DeepSeek peak-valley pricing since mid-July 2026)
// ---------------------------------------------------------------------------

/**
 * Peak hours in UTC:
 *   Window 1: 01:00 – 04:00
 *   Window 2: 06:00 – 10:00
 *
 * During peak hours, DeepSeek prices are 2× regular.
 * There is no API endpoint to query current pricing tier —
 * it's determined purely by the clock.
 */
const PEAK_WINDOWS: Array<{ start: number; end: number }> = [
  { start: 1, end: 4 },  // 01:00-04:00 UTC
  { start: 6, end: 10 }, // 06:00-10:00 UTC
]

export interface PeakPricingInfo {
  /** true if current UTC time falls within a peak window */
  isPeak: boolean
  /** Price multiplier (1 = normal, 2 = peak) */
  multiplier: number
  /** Human-readable label */
  label: string
  /** Seconds until next non-peak (if currently peak) or next peak (if currently off-peak) */
  secondsUntilChange: number
}

/**
 * Check if the given UTC hour is within peak pricing.
 */
function isPeakHour(utcHour: number): boolean {
  return PEAK_WINDOWS.some((w) => utcHour >= w.start && utcHour < w.end)
}

/**
 * Get seconds from `utcNow` until the next peak window starts (if currently
 * off-peak) or the current peak window ends (if currently peak).
 */
function secondsUntilNextChange(utcNow: Date): number {
  const hour = utcNow.getUTCHours()
  const minute = utcNow.getUTCMinutes()
  const second = utcNow.getUTCSeconds()
  const currentTotal = hour * 3600 + minute * 60 + second

  // All interesting timestamps in seconds-from-midnight-UTC
  const boundaries = PEAK_WINDOWS.flatMap((w) => [w.start * 3600, w.end * 3600])

  // If currently peak, find the end of this window
  const currentPeak = PEAK_WINDOWS.find((w) => hour >= w.start && hour < w.end)
  if (currentPeak) {
    const endSec = currentPeak.end * 3600
    return endSec - currentTotal
  }

  // Off-peak — find next peak start
  for (const b of boundaries) {
    if (b > currentTotal) return b - currentTotal
  }
  // No peak tomorrow? Wrap to first peak of next day
  return 86400 - currentTotal + PEAK_WINDOWS[0].start * 3600
}

/**
 * Get peak pricing info for the current time.
 */
export function getPeakPricing(now?: Date): PeakPricingInfo {
  const utcNow = now ?? new Date()
  const hour = utcNow.getUTCHours()
  const isPeak = isPeakHour(hour)

  return {
    isPeak,
    multiplier: isPeak ? 2 : 1,
    label: isPeak ? "×2 peak" : "×1 normal",
    secondsUntilChange: secondsUntilNextChange(utcNow),
  }
}

// ---------------------------------------------------------------------------
// Public helpers
// ---------------------------------------------------------------------------

const defaultThresholds: BalanceThresholds = { warning: 10, error: 3 }

/**
 * Map a USD balance to a theme color name.
 *
 * Default thresholds (configurable):
 *  - balance >  warning  → success (green)
 *  - balance >= error    → warning (yellow)
 *  - balance <  error    → error   (red)
 */
export function getBalanceColor(balance: number, thresholds?: BalanceThresholds): BalanceColor {
  const t = thresholds ?? defaultThresholds
  if (balance > t.warning) return "success"
  if (balance >= t.error) return "warning"
  return "error"
}

/**
 * Find a registered provider descriptor that matches the given providerID or modelID.
 *
 * A direct provider-id match always wins over a model-name match, so a routed
 * provider such as OpenRouter reports its own balance even when it serves a
 * model (e.g. deepseek/*) that another descriptor would otherwise claim.
 * Returns null if no balance provider supports this combination.
 */
export function findBalanceDescriptor(providerID: string, modelID: string): BalanceProviderDescriptor | null {
  const direct = registry.find((bp) => sameProvider(bp.id, providerID))
  if (direct) return direct
  return registry.find((bp) => bp.match(providerID, modelID)) ?? null
}

/** Provider ids are compared case-insensitively everywhere (matches the lowercased `match()` predicates). */
function sameProvider(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

/**
 * Find the actual Provider (from the configured providers list) that corresponds
 * to a balance-aware provider, given the current providerID and modelID.
 *
 * This performs two-level matching:
 *  1. Direct match: current provider IS a known balance provider
 *  2. Model-based match: model name contains a known balance provider keyword
 */
export function findBalanceProvider(
  providers: ReadonlyArray<{ id: string; key?: string; name?: string; options?: { baseURL?: string; baseUrl?: string } }>,
  currentPID: string,
  currentModelID: string,
): { providerID: string; apiKey: string; name: string; baseURL?: string } | null {
  const descriptor = findBalanceDescriptor(currentPID, currentModelID)
  if (!descriptor) return null

  // Direct match: current provider IS a known balance provider
  if (descriptor.match(currentPID, currentModelID) && sameProvider(descriptor.id, currentPID)) {
    for (const p of providers) {
      if (sameProvider(p.id, currentPID) && p.key) {
        return {
          providerID: p.id,
          apiKey: p.key,
          name: p.name ?? p.id,
          baseURL: p.options?.baseURL ?? p.options?.baseUrl,
        }
      }
    }
  }

  // Model-based match: find the provider that owns this model
  const descriptorID = descriptor.id.toLowerCase()
  for (const p of providers) {
    const lower = (p.id + (p.name ?? "")).toLowerCase()
    if (lower.includes(descriptorID) && p.key) {
      return {
        providerID: p.id,
        apiKey: p.key,
        name: p.name ?? p.id,
        baseURL: p.options?.baseURL ?? p.options?.baseUrl,
      }
    }
  }

  return null
}

/**
 * Fetch the balance for a known balance provider.
 *
 * Uses the in-memory cache (5-minute TTL). On cache miss, calls the
 * provider's fetch function and caches the result.
 *
 * Returns {@link Balance}: `unknown` on any failure (network error, missing API
 * key, provider without a balance API) — NEVER a fabricated `0`.
 */
export async function fetchBalance(providerID: string, apiKey: string, baseURL?: string): Promise<Balance> {
  const details = await fetchBalanceDetails(providerID, apiKey, baseURL)
  return details.status === "ok" ? okBalance(details.amount) : unknownBalance(details.reason)
}

/**
 * Fetch the richer balance result used by the dashboard: the amount plus any
 * usage statistics the provider exposes.
 *
 * Uses the same 5-minute in-memory cache as {@link fetchBalance}; the stats
 * flag is part of the cache key so a lightweight readout never hides the
 * statistics a dashboard asked for.
 */
export async function fetchBalanceDetails(
  providerID: string,
  apiKey: string,
  baseURL?: string,
  options?: BalanceFetchOptions,
): Promise<BalanceDetails> {
  if (!apiKey) return unknownBalanceDetails("no api key", "no_key")

  const ck = cacheKey(providerID.toLowerCase(), apiKey, options)
  const cached = cachedBalance(ck)
  if (cached !== undefined) return cached

  const desc = registry.find((bp) => sameProvider(bp.id, providerID))
  if (!desc) return unknownBalanceDetails("provider has no balance API", "unsupported")

  const value = await desc.fetch(apiKey, baseURL, options)
  setCachedBalance(ck, value)
  return value
}

/**
 * Localized user-facing text for a failed lookup. Raw HTTP status codes and
 * provider error bodies never reach the UI.
 */
export function balanceErrorText(balance: Balance | BalanceDetails | undefined): string {
  if (!balance || balance.status !== "unknown") return ""
  const code = "code" in balance ? balance.code : undefined
  switch (code) {
    case "no_key":
      return "Ключ API не задан"
    case "unauthorized":
      return "Неверный API ключ"
    case "rate_limited":
      return "Превышен лимит запросов"
    case "unsupported":
      return "Баланс недоступен через API"
    case "network":
      return "Нет связи с провайдером"
    case "parse":
    case "http":
      return "Ошибка получения данных"
    default:
      return "Ошибка получения данных"
  }
}

const moneyFormatters = new Map<string, Intl.NumberFormat>()

/** Format an amount in the provider's currency, in the user's locale. */
export function formatMoney(amount: number, currency = "USD"): string {
  const code = currency || "USD"
  let formatter = moneyFormatters.get(code)
  if (!formatter) {
    try {
      formatter = new Intl.NumberFormat("ru-RU", { style: "currency", currency: code })
    } catch {
      formatter = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    }
    moneyFormatters.set(code, formatter)
  }
  return formatter.format(amount)
}

/** The numeric balance, or undefined when the lookup is unknown. */
export function balanceAmount(balance: Balance | BalanceDetails | undefined): number | undefined {
  return balance?.status === "ok" ? balance.amount : undefined
}

/**
 * Theme color for a balance. Returns undefined for an unknown/absent balance so
 * the UI renders it muted instead of painting a fake red "no funds".
 */
export function balanceColorOf(
  balance: Balance | BalanceDetails | undefined,
  thresholds?: BalanceThresholds,
): BalanceColor | undefined {
  const amount = balanceAmount(balance)
  return amount === undefined ? undefined : getBalanceColor(amount, thresholds)
}
