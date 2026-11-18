// Model discovery: a provider whose loader can list models on demand (GitLab
// Duo) fills in ids that the static catalog does not ship.

import { Effect } from "effect"
import { ProviderID } from "../schema"
import { log } from "../helpers"
import type { InitContext } from "./context"

export function discoverModels(ctx: InitContext) {
  return Effect.gen(function* () {
    const gitlab = ProviderID.make("gitlab")
    if (ctx.discoveryLoaders[gitlab] && ctx.providers[gitlab] && ctx.isProviderAllowed(gitlab)) {
      yield* Effect.promise(async () => {
        try {
          const discovered = await ctx.discoveryLoaders[gitlab]()
          for (const [modelID, model] of Object.entries(discovered)) {
            if (!ctx.providers[gitlab].models[modelID]) {
              ctx.providers[gitlab].models[modelID] = model
            }
          }
        } catch (e) {
          log.warn("state discovery error", { id: "gitlab", error: e })
        }
      })
    }
  })
}
