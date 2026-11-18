// The instance build, in the order the catalog depends on: plugins, config,
// credentials, custom loaders, a config re-apply, discovery, then filtering.
// Each step lives in its own module; this file only sequences them and names
// the debug phases.

import { Effect } from "effect"
import type { Hooks } from "@nocowboy/plugin"
import type { Auth } from "../../auth"
import type { Config } from "@/config/config"
import type { RuntimeFlags } from "@/effect/runtime-flags"
import type { EffectBridge } from "@/effect/bridge"
import type * as ModelsDev from "../models"
import { ProviderID } from "../schema"
import { log } from "../helpers"
import type { CustomDep } from "../types"
import { createContext, type State } from "./context"
import { applyPluginModels } from "./plugins"
import { applyConfigProviders, reapplyConfig } from "./config"
import { applyApiKeys, applyEnv, applyPluginAuthLoaders } from "./keys"
import { applyCustomLoaders } from "./custom-loaders"
import { discoverModels } from "./discovery"
import { filterModels } from "./filter"

export interface BuildDeps {
  cfg: Config.Info
  modelsDev: Record<string, ModelsDev.Provider>
  runtimeFlags: RuntimeFlags.Info
  plugins: Hooks[]
  auths: Record<string, Auth.Info>
  envs: Record<string, string | undefined>
  auth: Auth.Interface
  bridge: EffectBridge.Shape
  dep: CustomDep
  mark: (name: string) => void
  /** Debug phase table, reported once the build finishes. */
  phases: Record<string, number>
}

export function buildState(deps: BuildDeps) {
  return Effect.gen(function* () {
    const ctx = createContext({
      cfg: deps.cfg,
      modelsDev: deps.modelsDev,
      runtimeFlags: deps.runtimeFlags,
      dep: deps.dep,
    })
    deps.mark("projection")
    log.info("init")

    yield* applyPluginModels(ctx, deps.plugins, deps.auth)
    deps.mark("pluginModels")

    applyConfigProviders(ctx)
    deps.mark("configProviders")

    deps.mark("authAndEnv")
    applyEnv(ctx, deps.plugins, deps.auths, deps.envs)
    applyApiKeys(ctx, deps.auths)

    yield* applyPluginAuthLoaders(ctx, deps.bridge, deps.plugins, deps.auth)
    deps.mark("pluginAuthLoaders")

    yield* applyCustomLoaders(ctx, deps.envs)
    deps.mark("customLoaders")

    reapplyConfig(ctx, deps.auths, deps.plugins)
    deps.mark("configReapply")

    yield* discoverModels(ctx)
    filterModels(ctx)
    deps.mark("filterModels")

    log.debug("init phases", {
      ...deps.phases,
      providers: Object.keys(ctx.providers).length,
      projected: ctx.projected.size,
    })

    return {
      models: ctx.languages,
      transcriptions: new Map(),
      providers: ctx.providers,
      project: ctx.project,
      catalog: ctx.buildCatalog,
      catalogIDs: Object.keys(deps.modelsDev).map((id) => ProviderID.make(id)),
      sdk: ctx.sdk,
      modelLoaders: ctx.modelLoaders,
      varsLoaders: ctx.varsLoaders,
    } satisfies State
  })
}
