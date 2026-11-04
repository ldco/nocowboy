/** @jsxImportSource @opentui/solid */
/**
 * The balance dashboard must render every provider row, not just the current
 * model's provider, and it must survive a provider whose balance cannot be
 * read.
 */
import { afterEach, expect, test } from "bun:test"
import { BalanceDialog } from "@/nocowboy/cli/cmd/tui/feature-plugins/sidebar/balance-dialog"
import { clearBalanceCache } from "@/nocowboy/provider-balance"
import { mountHeadless, waitForText, type HeadlessHarness } from "./headless-harness"
import { createFetch, json } from "../cmd/tui/sync-fixture"

const WIDTH = 120
const HEIGHT = 40

let current: HeadlessHarness | undefined
let originalFetch: typeof globalThis.fetch | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
  if (originalFetch) {
    globalThis.fetch = originalFetch
    originalFetch = undefined
  }
  clearBalanceCache()
})

function syncFetch() {
  return createFetch((url) => {
    if (url.pathname === "/config") return json({ lang: "ru" })
    if (url.pathname === "/config/providers") {
      return json({
        providers: [
          {
            id: "deepseek",
            name: "DeepSeek",
            source: "api",
            env: [],
            key: "sk-ds-harness",
            options: {},
            models: {},
          },
        ],
        default: {},
      })
    }
    if (url.pathname === "/provider") {
      return json({
        all: [
          { id: "deepseek", name: "DeepSeek" },
          { id: "openrouter", name: "OpenRouter" },
          { id: "anthropic", name: "Anthropic" },
        ],
        default: {},
        connected: ["deepseek"],
        failed: [],
      })
    }
    return undefined
  })
}

test("the dashboard lists connected and disconnected providers with a total", async () => {
  originalFetch = globalThis.fetch
  clearBalanceCache()
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input)
    if (url.includes("api.deepseek.com/v1/models")) {
      return new Response("{}", {
        status: 200,
        headers: { "x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-requests": "90" },
      })
    }
    if (url.includes("api.deepseek.com/user/balance")) {
      return new Response(
        JSON.stringify({
          balance_infos: [
            { currency: "USD", total_balance: "18.30", granted_balance: "2.00", topped_up_balance: "16.30" },
          ],
        }),
        { status: 200 },
      )
    }
    throw new Error(`unexpected balance request: ${url}`)
  }) as unknown as typeof fetch

  const fetcher = syncFetch()
  const harness = await mountHeadless(() => <BalanceDialog />, {
    width: WIDTH,
    height: HEIGHT,
    input: { fetch: fetcher.fetch },
  })
  current = harness

  const frame = await waitForText(harness.renderer, "Балансы провайдеров")
  expect(frame).toContain("DeepSeek")
  expect(frame).toContain("OpenRouter")
  expect(frame).toContain("не подключен")
  expect(frame).toContain("Итого доступно")
})
