// Custom loaders: the built-in table plus the NoCowboy-specific providers. A
// loader may filter models, contribute an SDK accessor or discover models.

import { Effect } from "effect"
import { ProviderID } from "../schema"
import type { Info } from "../info"
import { custom } from "../custom"
import { ncowboyCustomLoaders, patchCustomLoaderResult } from "@/nocowboy/provider/provider"
import { log } from "../helpers"
import type { InitContext } from "./context"

export function applyCustomLoaders(ctx: InitContext, envs: Record<string, string | undefined>) {
  return Effect.gen(function* () {
    const ncowboyEnv = envs
    for (const [id, fn] of Object.entries({ ...custom(ctx.dep), ...ncowboyCustomLoaders(ctx.dep) })) {
      const providerID = ProviderID.make(id)
      if (ctx.disabled.has(providerID)) continue
      const data = ctx.own(providerID)
      if (!data) {
        log.error("Provider does not exist in model list " + providerID)
        continue
      }
      const result = yield* fn(data)
      if (result) patchCustomLoaderResult(id, result, ncowboyEnv)
      if (result && (result.autoload || ctx.providers[providerID])) {
        if (result.getModel) ctx.modelLoaders[providerID] = result.getModel
        if (result.vars) ctx.varsLoaders[providerID] = result.vars
        if (result.discoverModels) ctx.discoveryLoaders[providerID] = result.discoverModels
        const opts = result.options ?? {}
        const patch: Partial<Info> = ctx.providers[providerID] ? { options: opts } : { source: "custom", options: opts }
        ctx.mergeProvider(providerID, patch)
      }
    }

  })
}
