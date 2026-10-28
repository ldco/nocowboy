import { Config } from "@/config/config"
import { Auth } from "@/auth"
import { ModelCache } from "./model-cache"
import * as Core from "@nocowboy/core/models"
import { Context, Effect, Layer } from "effect"
import { AI_SDK_PROVIDERS, NOCOWBOY_OPENROUTER_BASE, PROMPTS, resolveOpenRouterBase } from "@nocowboy/gateway"

export const Model = Core.Model
export type Model = Core.Model
export const Provider = Core.Provider
export type Provider = Core.Provider
export const CatalogModelStatus = Core.CatalogModelStatus
export type CatalogModelStatus = Core.CatalogModelStatus

export interface Interface extends Core.Interface {}

export class Service extends Context.Service<Service, Interface>()("@nocowboy/ModelsDev") {}

function baseURL(url: string | undefined, org: string | undefined) {
  if (!url) return
  const base = url.replace(/\/+$/, "")
  if (org) {
    if (base.includes("/api/organizations/")) return base
    if (base.endsWith("/api")) return `${base}/organizations/${org}`
    return `${base}/api/organizations/${org}`
  }
  if (base.includes("/openrouter")) return base
  if (base.endsWith("/api")) return `${base}/openrouter`
  return `${base}/api/openrouter`
}

/**
 * Drop providers this fork does not serve.
 *
 * The models.dev snapshot ships a `kilo` provider pointing at the vendor's
 * gateway; keeping it in the registry would let a model be routed to a host we
 * do not operate. `nocowboy` is re-added below from the configured gateway, so
 * its snapshot entry is dropped here as well.
 */
/**
 * Which base URL the `nocowboy` provider entry should advertise.
 *
 * The environment wins (that is the documented override), then the provider's
 * own `options.baseURL`, and an empty result means "do not register a provider"
 * — never a fallback host.
 */
export function resolveGatewayBase(envBase: string, configured?: string): string {
  if (envBase) return envBase
  return configured ? resolveOpenRouterBase(configured) : ""
}

export function stripForeignProviders<T extends Record<string, unknown>>(providers: T): T {
  delete providers.nocowboy
  delete providers.kilo
  return providers
}

export const layer: Layer.Layer<Service, never, Core.Service | Config.Service | Auth.Service | ModelCache.Service> =
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const core = yield* Core.Service
      const config = yield* Config.Service
      const auth = yield* Auth.Service
      const cache = yield* ModelCache.Service

      const get = Effect.fn("ModelsDev.get")(function* () {
        const providers = stripForeignProviders({ ...(yield* core.get()) })

        const cfg = yield* config.get()
        const disabled = new Set(cfg.disabled_providers ?? [])
        const enabled = cfg.enabled_providers ? new Set(cfg.enabled_providers) : undefined
        const allowed = (!enabled || enabled.has("nocowboy")) && !disabled.has("nocowboy")
        const apt = cfg.provider?.apertis?.options
        const aptURL = apt?.baseURL ?? "https://api.apertis.ai/v1"
        const aptOpts = apt?.baseURL ? { baseURL: apt.baseURL } : {}

        const addApertis = Effect.fnUntraced(function* () {
          if (providers.apertis) return
          const models = yield* cache.fetch("apertis", aptOpts).pipe(Effect.catch(() => Effect.succeed({})))
          providers.apertis = {
            id: "apertis",
            name: "Apertis",
            env: ["APERTIS_API_KEY"],
            api: aptURL,
            npm: "@ai-sdk/openai-compatible",
            models,
          }
          if (Object.keys(models).length === 0)
            yield* cache.refresh("apertis", aptOpts).pipe(Effect.ignore, Effect.forkDetach)
        })

        if (!allowed) {
          yield* addApertis()
          return providers
        }

        const opts = cfg.provider?.nocowboy?.options
        const info = yield* auth.get("nocowboy").pipe(Effect.catch(() => Effect.succeed(undefined)))
        const org = opts?.ncowboyOrganizationId ?? (info?.type === "oauth" ? info.accountId : undefined)
        const url = baseURL(opts?.baseURL, org)
        const fetch = {
          ...(url ? { baseURL: url } : {}),
          ...(org ? { ncowboyOrganizationId: org } : {}),
        }
        const models = yield* cache.fetch("nocowboy", fetch).pipe(Effect.catch(() => Effect.succeed({})))
        // No configured gateway means no provider at all: an empty base would
        // otherwise register `api: "/"` and route models at nothing. The base
        // may come from the environment or from the provider's config entry;
        // both are first-class, otherwise a config-only setup silently
        // registers no provider.
        const gatewayBase: string = resolveGatewayBase(NOCOWBOY_OPENROUTER_BASE, opts?.baseURL)
        if (Object.keys(models).length > 0 && gatewayBase) {
          providers.nocowboy = {
            id: "nocowboy",
            name: "NoCowboy Gateway",
            env: ["NOCOWBOY_API_KEY"],
            api: gatewayBase.endsWith("/") ? gatewayBase : `${gatewayBase}/`,
            npm: "@nocowboy/gateway",
            models,
          }
        }
        if (Object.keys(models).length === 0) yield* cache.refresh("nocowboy", fetch).pipe(Effect.ignore, Effect.forkDetach)
        yield* addApertis()
        return providers
      })

      return Service.of({ get, refresh: core.refresh })
    }),
  )

export const defaultLayer = layer.pipe(
  Layer.provide(Core.defaultLayer),
  Layer.provide(Config.defaultLayer),
  Layer.provide(Auth.defaultLayer),
  Layer.provide(ModelCache.defaultLayer),
)

export { AI_SDK_PROVIDERS, PROMPTS }
export * as ModelsDev from "./models"
