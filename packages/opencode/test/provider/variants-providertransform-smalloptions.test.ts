import { describe, expect, test } from "bun:test"
import { ProviderTransform } from "@/provider/transform"
import { createMockModel } from "./transform-support"

describe("ProviderTransform.variants", () => {
  describe("ProviderTransform.smallOptions", () => {
    describe("@nocowboy/gateway", () => {
      test("claude models use their default reasoning effort", () => {
        const model = createMockModel({
          id: "kilo/anthropic/claude-sonnet-4",
          providerID: "kilo",
          api: {
            id: "anthropic/claude-sonnet-4",
            url: "https://gateway.kilo.ai",
            npm: "@nocowboy/gateway",
          },
        })
        const result = ProviderTransform.smallOptions(model)
        expect(result).toEqual({ reasoning: { enabled: true } })
      })

      test("non-claude models use their default reasoning effort", () => {
        const model = createMockModel({
          id: "kilo/openai/gpt-4",
          providerID: "kilo",
          api: {
            id: "openai/gpt-4",
            url: "https://gateway.kilo.ai",
            npm: "@nocowboy/gateway",
          },
        })
        const result = ProviderTransform.smallOptions(model)
        expect(result).toEqual({ reasoning: { enabled: true } })
      })

      test("google models use their default reasoning effort", () => {
        const model = createMockModel({
          id: "kilo/google/gemini-2.0-flash",
          providerID: "kilo",
          api: {
            id: "google/gemini-2.0-flash",
            url: "https://gateway.kilo.ai",
            npm: "@nocowboy/gateway",
          },
        })
        const result = ProviderTransform.smallOptions(model)
        expect(result).toEqual({ reasoning: { enabled: true } })
      })
    })
  })

  describe("@ai-sdk/groq", () => {
    test("returns none and WIDELY_SUPPORTED_EFFORTS with thinkingLevel", () => {
      const model = createMockModel({
        id: "groq/llama-4",
        providerID: "groq",
        api: {
          id: "llama-4-sc",
          url: "https://api.groq.com",
          npm: "@ai-sdk/groq",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(Object.keys(result)).toEqual(["none", "low", "medium", "high"])
      expect(result.none).toEqual({
        reasoningEffort: "none",
      })
      expect(result.low).toEqual({
        reasoningEffort: "low",
      })
    })
  })

  describe("@ai-sdk/perplexity", () => {
    test("returns empty object", () => {
      const model = createMockModel({
        id: "perplexity/sonar-plus",
        providerID: "perplexity",
        api: {
          id: "sonar-plus",
          url: "https://api.perplexity.ai",
          npm: "@ai-sdk/perplexity",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(result).toEqual({})
    })
  })

  describe("ai-gateway-provider (cloudflare-ai-gateway)", () => {
    const cfModel = (apiId: string, releaseDate = "2024-01-01") =>
      createMockModel({
        id: `cloudflare-ai-gateway/${apiId}`,
        providerID: "cloudflare-ai-gateway",
        api: {
          id: apiId,
          url: "https://gateway.ai.cloudflare.com/v1/compat",
          npm: "ai-gateway-provider",
        },
        release_date: releaseDate,
      })

    for (const testCase of [
      { id: "openai/gpt-5.4", efforts: ["none", "low", "medium", "high", "xhigh"] },
      { id: "openai/gpt-5.2-codex", efforts: ["low", "medium", "high", "xhigh"] },
      { id: "openai/gpt-5.3-codex", efforts: ["none", "low", "medium", "high", "xhigh"] },
      { id: "openai/gpt-5-pro", efforts: ["high"] },
      { id: "openai/gpt-5.2-pro", efforts: ["medium", "high", "xhigh"] },
      { id: "openai/gpt-5-chat-latest", efforts: [] },
      { id: "openai/gpt-5.2-chat-latest", efforts: ["medium"] },
    ]) {
      test(`${testCase.id} returns supported reasoning efforts`, () => {
        const result = ProviderTransform.variants(cfModel(testCase.id, "2026-03-05"))
        expect(Object.keys(result)).toEqual(testCase.efforts)
      })
    }

    test("openai gpt-4o (no reasoning) returns empty", () => {
      const model = cfModel("openai/gpt-4o")
      model.capabilities.reasoning = false
      const result = ProviderTransform.variants(model)
      expect(result).toEqual({})
    })

    test("non-openai upstream falls back to widely-supported OAI efforts", () => {
      const result = ProviderTransform.variants(cfModel("anthropic/claude-sonnet-4-6"))
      expect(result).toEqual({
        low: { reasoningEffort: "low" },
        medium: { reasoningEffort: "medium" },
        high: { reasoningEffort: "high" },
      })
    })
  })
})
