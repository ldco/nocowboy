// Plugin hook: each plugin may contribute models for its provider. Runs before
// the config provider list is read, so a plugin's config() hook is in effect.

import { Effect } from "effect"
import type { Hooks } from "@nocowboy/plugin"
import type { Auth } from "../../auth"
import { ModelID, ProviderID } from "../schema"
import { toPublicInfo } from "../helpers"
import type { InitContext } from "./context"

export function applyPluginModels(ctx: InitContext, plugins: Hooks[], auth: Auth.Interface) {
  return Effect.gen(function* () {
    for (const hook of plugins) {
      const p = hook.provider
      const models = p?.models
      if (!p || !models) continue

      const providerID = ProviderID.make(p.id)
      if (ctx.disabled.has(providerID)) continue

      const provider = ctx.own(providerID)
      if (!provider) continue
      const pluginAuth = yield* auth.get(providerID).pipe(Effect.orDie)

      const next = yield* Effect.promise(async () => {
        const result = await models(toPublicInfo(provider) as never, { auth: pluginAuth })
        return Object.fromEntries(
          Object.entries(result).map(([id, model]) => [
            id,
            {
              ...model,
              id: ModelID.make(id),
              providerID,
            },
          ]),
        ) as typeof provider.models
      })
      ctx.owned.set(providerID, { ...provider, models: next })
    }

  })
}
