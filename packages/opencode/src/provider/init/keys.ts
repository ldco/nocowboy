// Credentials: env-var keys, stored API keys and plugin auth loaders. Each pass
// merges what it found into the provider record and never resolves a model.

import { Effect } from "effect"
import { ProviderID } from "../schema"
import { toPublicInfo } from "../helpers"
import type { Hooks } from "@nocowboy/plugin"
import type { Auth } from "../../auth"
import type { EffectBridge } from "@/effect/bridge"
import type { Info } from "../info"
import type { InitContext } from "./context"

export function applyEnv(
  ctx: InitContext,
  plugins: Hooks[],
  auths: Record<string, Auth.Info>,
  envs: Record<string, string | undefined>,
): void {
  // Iterate the id set instead of the projection: only providers whose env vars
  // are actually set are projected.
  const providerIDs = new Set<ProviderID>([
    ...Object.keys(ctx.modelsDev).map((id) => ProviderID.make(id)),
    ...ctx.owned.keys(),
  ])
  for (const providerID of providerIDs) {
    if (ctx.disabled.has(providerID)) continue
    if (auths[providerID]?.type === "oauth" && plugins.some((x) => x.auth?.provider === providerID && x.auth.loader)) {
      continue
    }
    const envList = ctx.owned.get(providerID)?.env ?? ctx.modelsDev[providerID]?.env ?? []
    const apiKey = envList.map((item) => envs[item]).find(Boolean)
    if (!apiKey) continue
    ctx.mergeProvider(providerID, {
      source: "env",
      key: envList.length === 1 ? apiKey : undefined,
    })
  }
}

export function applyApiKeys(ctx: InitContext, auths: Record<string, Auth.Info>): void {
    // load apikeys
    for (const [id, provider] of Object.entries(auths)) {
      const providerID = ProviderID.make(id)
      if (ctx.disabled.has(providerID)) continue
      if (provider.type === "api") {
        ctx.mergeProvider(providerID, {
          source: "api",
          key: provider.key,
        })
      }
    }
}

export function applyPluginAuthLoaders(
  ctx: InitContext,
  bridge: EffectBridge.Shape,
  plugins: Hooks[],
  auth: Auth.Interface,
) {
  return Effect.gen(function* () {
    // plugin auth loader - database now has entries for config ctx.providers
    for (const plugin of plugins) {
      if (!plugin.auth) continue
      const providerID = ProviderID.make(plugin.auth.provider)
      if (ctx.disabled.has(providerID)) continue

      const stored = yield* auth.get(providerID).pipe(Effect.orDie)
      if (!stored) continue
      if (!plugin.auth.loader) continue

      const loaderBase = ctx.base(providerID)
      if (!loaderBase) continue
      const options = yield* Effect.promise(() =>
        plugin.auth!.loader!(
          () => bridge.promise(auth.get(providerID).pipe(Effect.orDie)) as any,
          toPublicInfo(loaderBase),
        ),
      )
      const opts = options ?? {}
      const patch: Partial<Info> = ctx.providers[providerID] ? { options: opts } : { source: "custom", options: opts }
      ctx.mergeProvider(providerID, patch)
    }

  })
}
