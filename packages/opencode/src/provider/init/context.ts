// The working set a provider catalog is built from: the shared models.dev
// projection, the owned (mutable) copies merged from config, plugins and custom
// loaders, and the caches the service reads afterwards. Kept in one place so
// the init steps do not have to thread a dozen maps through each call.

import type { LanguageModelV3, TranscriptionModelV3 } from "@ai-sdk/provider"
import type { Config } from "@/config/config"
import type { RuntimeFlags } from "@/effect/runtime-flags"
import type * as ModelsDev from "../models"
import type { BundledSDK } from "../bundled"
import type { CustomDep, CustomDiscoverModels, CustomModelLoader, CustomVarsLoader } from "../types"
import type { Info } from "../info"
import { ProviderID } from "../schema"
import { fromModelsDevProvider } from "../catalog"
import { mergeInfo, toPublicInfo } from "../helpers"

export interface State {
  models: Map<string, LanguageModelV3>
  transcriptions: Map<string, TranscriptionModelV3>
  providers: Record<ProviderID, Info>
  /** Read-only models.dev projection of one provider, built on demand. */
  project: (providerID: ProviderID) => Info | undefined
  /** The full models.dev projection, materialized on first use. */
  catalog: () => Record<ProviderID, Info>
  /** Provider ids shipped by models.dev (the catalog's key set). */
  catalogIDs: ProviderID[]
  sdk: Map<string, BundledSDK>
  modelLoaders: Record<string, CustomModelLoader>
  varsLoaders: Record<string, CustomVarsLoader>
}

export interface InitContext {
  cfg: Config.Info
  modelsDev: Record<string, ModelsDev.Provider>
  runtimeFlags: RuntimeFlags.Info
  providers: Record<ProviderID, Info>
  languages: Map<string, LanguageModelV3>
  modelLoaders: Record<string, CustomModelLoader>
  varsLoaders: Record<string, CustomVarsLoader>
  discoveryLoaders: Record<string, CustomDiscoverModels>
  sdk: Map<string, BundledSDK>
  projected: Map<ProviderID, Info>
  owned: Map<ProviderID, Info>
  project: (providerID: ProviderID) => Info | undefined
  base: (providerID: ProviderID) => Info | undefined
  own: (providerID: ProviderID) => Info | undefined
  buildCatalog: () => Record<ProviderID, Info>
  mergeProvider: (providerID: ProviderID, provider: Partial<Info>) => void
  disabled: Set<string>
  isProviderAllowed: (providerID: ProviderID) => boolean
  dep: CustomDep
}

/**
 * The models.dev catalog is projected lazily, one provider at a time. Building
 * all 235 projections and deep-cloning them up front is the bulk of the
 * instance build, and the first `/config/providers` of a cold start blocks on
 * it while only ~6 providers are actually connected. `project` memoizes the
 * read-only projection; `own` copies a provider out of it before config,
 * plugins or custom loaders mutate it, so the shared catalog stays pristine.
 */
export function createContext(args: {
  cfg: Config.Info
  modelsDev: Record<string, ModelsDev.Provider>
  runtimeFlags: RuntimeFlags.Info
  dep: CustomDep
}): InitContext {
  const projected = new Map<ProviderID, Info>()
  const project = (providerID: ProviderID): Info | undefined => {
    const cached = projected.get(providerID)
    if (cached) return cached
    const source = args.modelsDev[providerID]
    if (!source) return undefined
    const info = fromModelsDevProvider(source)
    projected.set(providerID, info)
    return info
  }
  const owned = new Map<ProviderID, Info>()
  const base = (providerID: ProviderID): Info | undefined => owned.get(providerID) ?? project(providerID)
  const own = (providerID: ProviderID): Info | undefined => {
    const existing = owned.get(providerID)
    if (existing) return existing
    const source = project(providerID)
    if (!source) return undefined
    const copy = toPublicInfo(source)
    owned.set(providerID, copy)
    return copy
  }
  const buildCatalog = (): Record<ProviderID, Info> => {
    for (const id of Object.keys(args.modelsDev)) project(ProviderID.make(id))
    return Object.fromEntries(projected) as Record<ProviderID, Info>
  }

  const providers: Record<ProviderID, Info> = {} as Record<ProviderID, Info>
  const disabled = new Set(args.cfg.disabled_providers ?? [])
  const enabled = args.cfg.enabled_providers ? new Set(args.cfg.enabled_providers) : null
  const isProviderAllowed = (providerID: ProviderID): boolean => {
    if (enabled && !enabled.has(providerID)) return false
    if (disabled.has(providerID)) return false
    return true
  }
  const mergeProvider = (providerID: ProviderID, provider: Partial<Info>) => {
    const existing = providers[providerID]
    if (existing) {
      providers[providerID] = mergeInfo(existing, provider)
      return
    }
    const match = base(providerID)
    if (!match) return
    // The merged provider is mutated later (model filtering, variants), so it
    // must not share objects with the read-only projection.
    providers[providerID] = mergeInfo(toPublicInfo(match), provider)
  }

  return {
    cfg: args.cfg,
    modelsDev: args.modelsDev,
    runtimeFlags: args.runtimeFlags,
    providers,
    languages: new Map<string, LanguageModelV3>(),
    modelLoaders: {},
    varsLoaders: {},
    discoveryLoaders: {},
    sdk: new Map<string, BundledSDK>(),
    projected,
    owned,
    project,
    base,
    own,
    buildCatalog,
    mergeProvider,
    disabled,
    isProviderAllowed,
    dep: args.dep,
  }
}
