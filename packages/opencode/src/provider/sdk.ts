// Resolving a language-model SDK for one model: options, the provider-aware
// fetch, then the cached SDK itself. Any failure surfaces as `InitError`.

import { InitError } from "./errors"
import { log } from "./helpers"
import { installFetch } from "./sdk/fetch"
import { buildSdkOptions } from "./sdk/options"
import { loadSdk } from "./sdk/load"
import type { Model } from "./info"
import type { State } from "./init/context"

export async function resolveSDK(model: Model, s: State, envs: Record<string, string | undefined>) {
  try {
    using _ = log.time("getSDK", {
      providerID: model.providerID,
    })
    const { options, key } = buildSdkOptions(model, s, envs)
    const existing = s.sdk.get(key)
    if (existing) return existing
    installFetch(model, options)
    return await loadSdk(model, options, s, key)
  } catch (e) {
    throw new InitError({ providerID: model.providerID, cause: e })
  }
}
