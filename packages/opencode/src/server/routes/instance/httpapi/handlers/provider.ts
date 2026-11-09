import { ProviderAuth } from "@/provider/auth"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { ProviderID } from "@/provider/schema"
import { pickBy } from "remeda"
import { ModelCache } from "@/provider/model-cache"
import { disposeAllInstancesAfterProviderAuthCallback } from "@/nocowboy/server/provider-auth-lifecycle"
import { providerMetadata } from "@/nocowboy/provider/metadata"
import { filterPromptTrainingModels } from "@/nocowboy/provider/model-filter"
import { Effect, Schema } from "effect"
import * as Log from "@nocowboy/core/util/log"

const log = Log.create({ service: "provider.http" })
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { ProviderAuthApiError, ProviderListQuery } from "../groups/provider"

function mapProviderAuthError<A, R>(self: Effect.Effect<A, ProviderAuth.Error, R>) {
  return self.pipe(
    Effect.mapError((error) => {
      if (error instanceof ProviderAuth.OauthMissing) {
        return new ProviderAuthApiError({ name: error._tag, data: { providerID: error.providerID } })
      }
      if (error instanceof ProviderAuth.OauthCodeMissing) {
        return new ProviderAuthApiError({ name: error._tag, data: { providerID: error.providerID } })
      }
      if (error instanceof ProviderAuth.OauthCallbackFailed) {
        return new ProviderAuthApiError({ name: error._tag, data: {} })
      }
      if (error instanceof ProviderAuth.ValidationFailed) {
        return new ProviderAuthApiError({ name: error._tag, data: { field: error.field, message: error.message } })
      }
      return new ProviderAuthApiError({ name: "BadRequest", data: {} })
    }),
  )
}

export const providerHandlers = HttpApiBuilder.group(InstanceHttpApi, "provider", (handlers) =>
  Effect.gen(function* () {
    const cfg = yield* Config.Service
    const provider = yield* Provider.Service
    const svc = yield* ProviderAuth.Service
    const cache = yield* ModelCache.Service

    const list = Effect.fn("ProviderHttpApi.list")(function* (ctx: { query: typeof ProviderListQuery.Type }) {
      const started = Date.now()
      // Temporary A/B probe: measures how much of the request is payload
      // production/encoding, independent of provider state construction.
      if (process.env.NOCOWBOY_BOOT_DIAG === "empty") return { all: [], default: {}, connected: [], failed: [] }
      const config = yield* cfg.get()
      // The catalog is the models.dev projection the instance already built;
      // rebuilding it here (one fromModelsDevProvider per provider) was a
      // duplicate of the same work done at instance init.
      const catalog = yield* provider.catalog()
      const catalogMs = Date.now() - started
      const disabled = new Set(config.disabled_providers ?? [])
      const enabled = config.enabled_providers ? new Set(config.enabled_providers) : undefined
      const filtered: Record<string, Provider.Info> = {}
      for (const [key, value] of Object.entries(catalog)) {
        if ((enabled ? enabled.has(key) : true) && !disabled.has(key)) filtered[key] = value
      }
      const connected = yield* provider.list()
      const listedMs = Date.now() - started
      const merged = filterPromptTrainingModels(Object.assign(filtered, connected), config.hide_prompt_training_models === true)
      const mergedMs = Date.now() - started
      const failed = yield* cache.failedProviders()
      // Note: connected only contains providers with non-empty models after Provider.Service.list(),
      // so failed must be checked explicitly for providers whose fetch returned an error.
      const failedSet = new Set(failed)
      const validProviders = pickBy(
        merged,
        (item, id) => Object.keys(item.models).length > 0 || id in connected || failedSet.has(id),
      )
      // Catalog entries are plain models.dev data; only the connected providers
      // can carry runtime values (options.fetch and friends) that the wire must
      // not see, so only those are cloned through toPublicInfo.
      const includeModels = ctx.query.models !== "none"
      const allPublic = Object.values(validProviders).map((item) => {
        const publicItem = item.id in connected ? Provider.toPublicInfo(item) : item
        return {
          ...publicItem,
          models: includeModels ? publicItem.models : {},
          metadata: providerMetadata(item.id),
        }
      })
      const publicMs = Date.now() - started
      const result = {
        all: allPublic,
        default: Provider.defaultModelIDs(pickBy(validProviders, (item) => Object.keys(item.models).length > 0)),
        connected: Object.keys(connected),
        failed,
      }
      log.debug("list", {
        duration: Date.now() - started,
        catalogMs,
        listedMs,
        mergedMs,
        publicMs,
        providers: allPublic.length,
        catalogProviders: Object.keys(catalog).length,
        models: includeModels ? "full" : "none",
      })
      return result
    })

    const auth = Effect.fn("ProviderHttpApi.auth")(function* () {
      return yield* svc.methods()
    })

    const authorize = Effect.fn("ProviderHttpApi.authorize")(function* (ctx: {
      params: { providerID: ProviderID }
      payload: ProviderAuth.AuthorizeInput
    }) {
      return yield* mapProviderAuthError(
        svc.authorize({
          providerID: ctx.params.providerID,
          method: ctx.payload.method,
          inputs: ctx.payload.inputs,
        }),
      )
    })

    const authorizeRaw = Effect.fn("ProviderHttpApi.authorizeRaw")(function* (ctx: {
      params: { providerID: ProviderID }
      request: HttpServerRequest.HttpServerRequest
    }) {
      const body = yield* Effect.orDie(ctx.request.text)
      const payload = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ProviderAuth.AuthorizeInput))(body).pipe(
        Effect.mapError(() => new ProviderAuthApiError({ name: "BadRequest", data: {} })),
      )
      // Match legacy route behavior: when authorize() resolves without a
      // result (e.g. no further redirect), serialize as JSON `null` instead
      // of an empty body so clients can `.json()` parse the response.
      const result = yield* authorize({ params: ctx.params, payload })
      return HttpServerResponse.jsonUnsafe(result ?? null)
    })

    const callback = Effect.fn("ProviderHttpApi.callback")(function* (ctx: {
      params: { providerID: ProviderID }
      payload: ProviderAuth.CallbackInput
    }) {
      yield* mapProviderAuthError(
        svc.callback({
          providerID: ctx.params.providerID,
          method: ctx.payload.method,
          code: ctx.payload.code,
        }),
      )
      yield* disposeAllInstancesAfterProviderAuthCallback()
      return true
    })

    return handlers
      .handle("list", list)
      .handle("auth", auth)
      .handleRaw("authorize", authorizeRaw)
      .handle("callback", callback)
  }),
)
