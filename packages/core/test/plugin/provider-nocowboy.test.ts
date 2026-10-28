import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { PluginV2 } from "@nocowboy/core/plugin"
import { ProviderPlugins } from "@nocowboy/core/plugin/provider"
import { NoCowboyPlugin } from "@nocowboy/core/plugin/provider/nocowboy"
import { expectPluginRegistered, it, model, provider, withEnv } from "./provider-helper"

describe("NoCowboyPlugin", () => {
  it.effect("is registered so legacy referer headers can be applied", () =>
    Effect.sync(() =>
      expectPluginRegistered(
        ProviderPlugins.map((item) => item.id),
        "nocowboy",
      ),
    ),
  )

  it.effect("applies referer headers only to nocowboy", () =>
    Effect.gen(function* () {
      const plugin = yield* PluginV2.Service
      yield* plugin.add(NoCowboyPlugin)
      const result = yield* plugin.trigger(
        "provider.update",
        {},
        {
          provider: provider("nocowboy", {
            options: { headers: { Existing: "value" }, body: {}, aisdk: { provider: {}, request: {} } },
          }),
          cancel: false,
        },
      )
      const ignored = yield* plugin.trigger("provider.update", {}, { provider: provider("openrouter"), cancel: false })
      expect(result.provider.options.headers).toEqual({
        Existing: "value",
        "HTTP-Referer": "https://nocowboy.ai/",
        "X-Title": "NoCowboy"
      })
      expect(ignored.provider.options.headers).toEqual({})
    }),
  )

  it.effect("uses the exact NoCowboy header casing and set", () =>
    Effect.gen(function* () {
      const plugin = yield* PluginV2.Service
      yield* plugin.add(NoCowboyPlugin)
      const result = yield* plugin.trigger("provider.update", {}, { provider: provider("nocowboy"), cancel: false })

      expect(result.provider.options.headers).toEqual({
        "HTTP-Referer": "https://nocowboy.ai/",
        "X-Title": "NoCowboy"
      })
      expect(result.provider.options.headers).not.toHaveProperty("http-referer")
      expect(result.provider.options.headers).not.toHaveProperty("x-title")
      expect(result.provider.options.headers).not.toHaveProperty("X-Source")
    }),
  )

  it.effect("uses the provider-id guard instead of endpoint package matching", () =>
    Effect.gen(function* () {
      const plugin = yield* PluginV2.Service
      yield* plugin.add(NoCowboyPlugin)
      const matchingID = yield* plugin.trigger(
        "provider.update",
        {},
        {
          provider: provider("nocowboy", {
            endpoint: { type: "aisdk", package: "not-kilo" },
          }),
          cancel: false,
        },
      )
      const matchingPackage = yield* plugin.trigger(
        "provider.update",
        {},
        {
          provider: provider("custom-kilo", {
            endpoint: { type: "aisdk", package: "kilo" },
          }),
          cancel: false,
        },
      )

      expect(matchingID.provider.options.headers).toEqual({
        "HTTP-Referer": "https://nocowboy.ai/",
        "X-Title": "NoCowboy"
      })
      expect(matchingPackage.provider.options.headers).toEqual({})
    }),
  )

  it.effect("routes the catalog through the NoCowboy gateway SDK", () =>
    withEnv({ NOCOWBOY_API_KEY: undefined, NOCOWBOY_ORG_ID: undefined }, () =>
      Effect.gen(function* () {
        const plugin = yield* PluginV2.Service
        yield* plugin.add(NoCowboyPlugin)
        const updated = yield* plugin.trigger(
          "provider.update",
          {},
          {
            provider: provider("nocowboy", {
              endpoint: { type: "aisdk", package: "@ai-sdk/openai-compatible", url: "https://vendor.example.test" },
              options: {
                headers: {},
                body: {},
                aisdk: { provider: { apiKey: "stored-token" }, request: {} },
              },
            }),
            cancel: false,
          },
        )

        // No gateway configured in this environment: the endpoint must not be
        // rewritten to an empty URL, and the token is still normalised.
        expect((updated.provider.endpoint as { url?: string } | undefined)?.url).toBe("https://vendor.example.test")
        expect(updated.provider.options.aisdk.provider.nocowboyToken).toBe("stored-token")

        const result = yield* plugin.trigger(
          "aisdk.sdk",
          {
            model: model("nocowboy", "nocowboy-auto/free"),
            package: "@nocowboy/gateway",
            options: updated.provider.options.aisdk.provider,
          },
          {},
        )
        // @nocowboy/gateway is a stub: `createNoCowboy()` is async and resolves
        // to the SDK shape the provider adapter expects.
        expect(result.sdk).toBeDefined()
        expect(typeof (result.sdk as unknown as Promise<unknown>).then).toBe("function")
      }),
    ),
  )

  it.effect("keeps authenticated credentials ahead of inherited environment keys", () =>
    withEnv({ NOCOWBOY_API_KEY: "environment-token", NOCOWBOY_ORG_ID: "environment-org" }, () =>
      Effect.gen(function* () {
        const plugin = yield* PluginV2.Service
        yield* plugin.add(NoCowboyPlugin)
        const result = yield* plugin.trigger(
          "provider.update",
          {},
          {
            provider: provider("nocowboy", {
              enabled: { via: "auth", service: "nocowboy" },
              options: {
                headers: {},
                body: {},
                aisdk: {
                  provider: { apiKey: "authenticated-token", nocowboyOrganizationId: "authenticated-org" },
                  request: {},
                },
              },
            }),
            cancel: false,
          },
        )

        expect(result.provider.enabled).toEqual({ via: "auth", service: "nocowboy" })
        expect(result.provider.options.aisdk.provider.nocowboyToken).toBe("authenticated-token")
        expect(result.provider.options.aisdk.provider.nocowboyOrganizationId).toBe("environment-org")
      }),
    ),
  )

  it.effect("keeps anonymous models available without credentials", () =>
    withEnv({ NOCOWBOY_API_KEY: undefined, NOCOWBOY_ORG_ID: undefined }, () =>
      Effect.gen(function* () {
        const plugin = yield* PluginV2.Service
        yield* plugin.add(NoCowboyPlugin)
        const result = yield* plugin.trigger("provider.update", {}, { provider: provider("nocowboy"), cancel: false })

        expect(result.provider.enabled).toEqual({ via: "custom", data: { anonymous: true } })
        expect(result.provider.options.aisdk.provider.nocowboyToken).toBe("anonymous")
      }),
    ),
  )
})
