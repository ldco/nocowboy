import { describe, expect, test } from "bun:test"
import * as legacy from "../src/constants"
import * as canonical from "../src/api/constants"
import {
  ENV_NOCOWBOY_API_URL,
  NOCOWBOY_CHAT_URL_ENV,
  NOCOWBOY_EVENT_SERVICE_URL_ENV,
  PROMPTS,
  AI_SDK_PROVIDERS,
  HEADER_NOCOWBOY_ORGANIZATIONID,
  HEADER_FEATURE,
  NOCOWBOY_DEFAULT_PROVIDER_NAME,
  resolveApiBase,
  resolveChatUrl,
  resolveEventServiceUrl,
  resolveOpenRouterBase,
} from "../src/api/constants"

describe("gateway constants", () => {
  test("the legacy entrypoint is the same table as the canonical one", () => {
    // Regression: index.ts re-exported a stale copy with empty values, so the
    // provider registry never saw NOCOWBOY_API_URL.
    expect(legacy.NOCOWBOY_API_BASE).toBe(canonical.NOCOWBOY_API_BASE)
    expect(legacy.NOCOWBOY_OPENROUTER_BASE).toBe(canonical.NOCOWBOY_OPENROUTER_BASE)
    expect(legacy.PROMPTS).toEqual(canonical.PROMPTS)
    expect(legacy.AI_SDK_PROVIDERS).toEqual(canonical.AI_SDK_PROVIDERS)
    expect(legacy.HEADER_FEATURE).toBe(canonical.HEADER_FEATURE)
  })

  test("the API base comes from the environment and has no vendor default", () => {
    expect(resolveApiBase({})).toBe("")
    expect(resolveApiBase({ [ENV_NOCOWBOY_API_URL]: "  " })).toBe("")
    expect(resolveApiBase({ [ENV_NOCOWBOY_API_URL]: "https://gateway.example.test" })).toBe(
      "https://gateway.example.test",
    )
  })

  test("chat and event-service URLs are opt-in and never default to a host", () => {
    expect(resolveChatUrl({})).toBe("")
    expect(resolveChatUrl({ [NOCOWBOY_CHAT_URL_ENV]: "https://chat.example.test" })).toBe(
      "https://chat.example.test",
    )
    expect(resolveEventServiceUrl({})).toBe("")
    expect(resolveEventServiceUrl({ [NOCOWBOY_EVENT_SERVICE_URL_ENV]: "wss://events.example.test" })).toBe(
      "wss://events.example.test",
    )
  })

  test("the OpenRouter base is derived only when a base exists", () => {
    expect(resolveOpenRouterBase("")).toBe("")
    expect(resolveOpenRouterBase("https://gateway.example.test")).toBe(
      "https://gateway.example.test/api/openrouter",
    )
    expect(resolveOpenRouterBase("https://gateway.example.test/")).toBe(
      "https://gateway.example.test/api/openrouter",
    )
  })

  test("config literal lists are populated (empty lists make the schemas useless)", () => {
    expect(PROMPTS.length).toBeGreaterThan(0)
    expect(AI_SDK_PROVIDERS.length).toBeGreaterThan(0)
    expect(new Set(PROMPTS).size).toBe(PROMPTS.length)
    expect(new Set(AI_SDK_PROVIDERS).size).toBe(AI_SDK_PROVIDERS.length)
  })

  test("headers use the NoCowboy casing the provider adapter sends", () => {
    expect(HEADER_FEATURE).toBe("X-NOCOWBOY-FEATURE")
    expect(HEADER_NOCOWBOY_ORGANIZATIONID).toBe("X-NOCOWBOY-ORGANIZATIONID")
  })

  test("the default provider name is ours, not the vendor's", () => {
    expect(NOCOWBOY_DEFAULT_PROVIDER_NAME).toBe("nocowboy")
  })
})
