// Built-in loaders for the first-party providers and single-API gateways.

import { Effect } from "effect"
import { iife } from "@/util/iife"
import type { CustomDep, CustomLoader } from "../types"
import type { Info } from "../info"
import { useLanguageModel, selectAzureLanguageModel, shouldUseCopilotResponsesApi } from "../helpers"

export function firstPartyLoaders(dep: CustomDep): Record<string, CustomLoader> {
  return {
    anthropic: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "anthropic-beta": "interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14",
          },
        },
      }),
    nocowboy: Effect.fnUntraced(function* (input: Info) {
      const env = yield* dep.env()
      const hasKey = iife(() => {
        if (input.env.some((item) => env[item])) return true
        return false
      })
      const ok =
        hasKey ||
        Boolean(yield* dep.auth(input.id)) ||
        Boolean((yield* dep.config()).provider?.["nocowboy"]?.options?.apiKey)

      if (!ok) {
        for (const [key, value] of Object.entries(input.models)) {
          if (value.cost.input === 0) continue
          delete input.models[key]
        }
      }

      return {
        autoload: Object.keys(input.models).length > 0,
        options: ok ? {} : { apiKey: "public" },
      }
    }),
    openai: () =>
      Effect.succeed({
        autoload: false,
        async getModel(sdk: any, modelID: string, _options?: Record<string, any>) {
          return sdk.responses(modelID)
        },
        options: {},
      }),
    xai: () =>
      Effect.succeed({
        autoload: false,
        async getModel(sdk: any, modelID: string, _options?: Record<string, any>) {
          return sdk.responses(modelID)
        },
        options: {},
      }),
    "github-copilot": () =>
      Effect.succeed({
        autoload: false,
        async getModel(sdk: any, modelID: string, _options?: Record<string, any>) {
          if (useLanguageModel(sdk)) return sdk.languageModel(modelID)
          return shouldUseCopilotResponsesApi(modelID) ? sdk.responses(modelID) : sdk.chat(modelID)
        },
        options: {},
      }),
  }
}

/** Single-API gateways (OpenAI-compatible endpoints). */
export function gatewayLoaders(dep: CustomDep): Record<string, CustomLoader> {
  return {
    llmgateway: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "HTTP-Referer": "https://nocowboy.dev/",
            "X-Title": "NoCowboy",
            "X-Source": "nocowboy",
          },
        },
      }),
    openrouter: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "HTTP-Referer": "https://nocowboy.dev/",
            "X-Title": "NoCowboy",
          },
        },
      }),
    nvidia: (provider) =>
      Effect.succeed({
        autoload: provider.source === "config",
        options: {
          headers: {
            "HTTP-Referer": "https://nocowboy.dev/",
            "X-Title": "NoCowboy",
            "X-BILLING-INVOKE-ORIGIN": "NoCowboy",
          },
        },
      }),
    vercel: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "http-referer": "https://nocowboy.dev/",
            "x-title": "NoCowboy",
          },
        },
      }),
    zenmux: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "HTTP-Referer": "https://nocowboy.dev/",
            "X-Title": "NoCowboy",
          },
        },
      }),
    cerebras: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "X-Cerebras-3rd-Party-Integration": "NoCowboy",
          },
        },
      }),
  }
}

/** Every built-in first-party loader and gateway. */
export function coreLoaders(dep: CustomDep): Record<string, CustomLoader> {
  return { ...firstPartyLoaders(dep), ...gatewayLoaders(dep) }
}
