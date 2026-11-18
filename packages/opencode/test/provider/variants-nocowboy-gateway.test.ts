import { describe, expect, test } from "bun:test"
import { ProviderTransform } from "@/provider/transform"
import { createMockModel } from "./transform-support"

describe("ProviderTransform.variants", () => {
  describe("@nocowboy/gateway", () => {
    test("claude models return empty variants (reasoning disabled)", () => {
      const model = createMockModel({
        id: "kilo/anthropic/claude-sonnet-4",
        providerID: "kilo",
        capabilities: { reasoning: false },
        api: {
          id: "anthropic/claude-sonnet-4",
          url: "https://gateway.kilo.ai",
          npm: "@nocowboy/gateway",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual([])
    })

    test("anthropic models in api.id return empty variants (reasoning disabled)", () => {
      const model = createMockModel({
        id: "kilo/anthropic/claude-opus-4",
        providerID: "kilo",
        capabilities: { reasoning: false },
        api: {
          id: "anthropic/claude-opus-4",
          url: "https://gateway.kilo.ai",
          npm: "@nocowboy/gateway",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual([])
    })

    test("gpt models return OPENAI_EFFORTS with reasoning", () => {
      const model = createMockModel({
        id: "kilo/openai/gpt-5",
        providerID: "kilo",
        api: {
          id: "openai/gpt-5",
          url: "https://gateway.kilo.ai",
          npm: "@nocowboy/gateway",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual(["none", "minimal", "low", "medium", "high", "xhigh"])
      expect(result.low).toEqual({ reasoning: { effort: "low" } })
    })

    test("gemini-3 models return OPENAI_EFFORTS with reasoning and encrypted content", () => {
      const model = createMockModel({
        id: "kilo/google/gemini-3-pro",
        providerID: "kilo",
        api: {
          id: "google/gemini-3-pro",
          url: "https://gateway.kilo.ai",
          npm: "@nocowboy/gateway",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual(["none", "minimal", "low", "medium", "high", "xhigh"])
    })

    test("non-qualifying models return empty object", () => {
      const model = createMockModel({
        id: "kilo/meta/llama-4",
        providerID: "kilo",
        api: {
          id: "meta/llama-4",
          url: "https://gateway.kilo.ai",
          npm: "@nocowboy/gateway",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(result).toEqual({})
    })

    test("grok-3-mini returns low and high with reasoning", () => {
      const model = createMockModel({
        id: "kilo/x-ai/grok-3-mini",
        providerID: "kilo",
        api: {
          id: "x-ai/grok-3-mini",
          url: "https://gateway.kilo.ai",
          npm: "@nocowboy/gateway",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual(["low", "high"])
      expect(result.low).toEqual({ reasoning: { effort: "low" } })
      expect(result.high).toEqual({ reasoning: { effort: "high" } })
    })

    test("codex models return OPENAI_EFFORTS with object-based reasoning format", () => {
      const model = createMockModel({
        id: "kilo/openai/gpt-5.2-codex",
        providerID: "kilo",
        api: {
          id: "openai/gpt-5.2-codex",
          url: "https://gateway.kilo.ai",
          npm: "@nocowboy/gateway",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual(["none", "minimal", "low", "medium", "high", "xhigh"])
      expect(result.low).toEqual({ reasoning: { effort: "low" } })
      expect(result.high).toEqual({ reasoning: { effort: "high" } })
      expect(result.xhigh).toEqual({ reasoning: { effort: "xhigh" } })
    })

    // kilocode_change start
    test("mercury-2 uses server-provided variants from kilo gateway", () => {
      const serverVariants = {
        low: { reasoningEffort: "low" },
        medium: { reasoningEffort: "medium" },
        high: { reasoningEffort: "high" },
      }
      const model = createMockModel({
        id: "kilo/inception/mercury-2",
        providerID: "kilo",
        api: {
          id: "inception/mercury-2",
          url: "https://gateway.kilo.ai",
          npm: "@nocowboy/gateway",
        },
        variants: serverVariants,
      })
      const result = ProviderTransform.variants(model)
      expect(result).toEqual(serverVariants)
      expect(Object.keys(result)).toEqual(["low", "medium", "high"])
    })
    // kilocode_change end
  })
})
