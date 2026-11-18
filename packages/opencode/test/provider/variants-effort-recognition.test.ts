import { describe, expect, test } from "bun:test"
import { ProviderTransform } from "@/provider/transform"
import { createMockModel } from "./transform-support"

describe("ProviderTransform.variants", () => {
  for (const provider of [
    { name: "@ai-sdk/google", providerID: "google", url: "https://generativelanguage.googleapis.com" },
    { name: "@ai-sdk/google-vertex", providerID: "google-vertex", url: "https://vertexai.googleapis.com" },
  ]) {
    describe(provider.name, () => {
      for (const testCase of [
        {
          apiId: "gemini-2.5-pro",
          efforts: ["high", "max"],
          expectedHigh: { thinkingConfig: { includeThoughts: true, thinkingBudget: 16_000 } },
          expectedMax: { thinkingConfig: { includeThoughts: true, thinkingBudget: 32_768 } },
        },
        {
          apiId: "gemini-2.5-flash",
          efforts: ["high", "max"],
          expectedHigh: { thinkingConfig: { includeThoughts: true, thinkingBudget: 16_000 } },
          expectedMax: { thinkingConfig: { includeThoughts: true, thinkingBudget: 24_576 } },
        },
        {
          apiId: "gemini-3-pro-preview",
          efforts: ["low", "medium", "high"],
          expectedHigh: { thinkingConfig: { includeThoughts: true, thinkingLevel: "high" } },
        },
        {
          apiId: "gemini-3.1-pro-preview",
          efforts: ["low", "medium", "high"],
          expectedHigh: { thinkingConfig: { includeThoughts: true, thinkingLevel: "high" } },
        },
        {
          apiId: "gemini-3-flash-preview",
          efforts: ["minimal", "low", "medium", "high"],
          expectedHigh: { thinkingConfig: { includeThoughts: true, thinkingLevel: "high" } },
        },
        {
          apiId: "gemini-3.1-flash-lite",
          efforts: ["minimal", "low", "medium", "high"],
          expectedHigh: { thinkingConfig: { includeThoughts: true, thinkingLevel: "high" } },
        },
        {
          apiId: "gemini-3.1-flash-image-preview",
          efforts: ["minimal", "high"],
          expectedHigh: { thinkingConfig: { includeThoughts: true, thinkingLevel: "high" } },
        },
        {
          apiId: "gemini-3-pro-image-preview",
          efforts: ["high"],
          expectedHigh: { thinkingConfig: { includeThoughts: true, thinkingLevel: "high" } },
        },
      ]) {
        test(`${testCase.apiId} returns supported thinking controls`, () => {
          const result = ProviderTransform.variants(
            createMockModel({
              id: `${provider.providerID}/${testCase.apiId}`,
              providerID: provider.providerID,
              api: {
                id: testCase.apiId,
                url: provider.url,
                npm: provider.name,
              },
            }),
          )
          expect(Object.keys(result)).toEqual(testCase.efforts)
          expect(result.high).toEqual(testCase.expectedHigh)
          if (testCase.expectedMax) expect(result.max).toEqual(testCase.expectedMax)
        })
      }
    })
  }

  describe("@ai-sdk/cohere", () => {
    test("returns empty object", () => {
      const model = createMockModel({
        id: "cohere/command-r",
        providerID: "cohere",
        api: {
          id: "command-r",
          url: "https://api.cohere.com",
          npm: "@ai-sdk/cohere",
        },
      })
      const result = ProviderTransform.variants(model)
      expect(result).toEqual({})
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
})
