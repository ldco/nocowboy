import { Provider } from "@/provider/provider"
import { ModelID, ProviderID } from "@/provider/schema"
import type { KiloClient } from "@nocowboy/sdk/v2"
import type { ACPConfig } from "../types"
import { log } from "./log"

type ModelRef = { providerID: ProviderID; modelID: ModelID }
type ProviderModel = { id: string; providerID: string }
type ProviderRow = { id: string; models: Record<string, ProviderModel> }

export const fetchDefaultModel = async () => null

/**
 * The model a session starts with: the configured one, else the model of the
 * last session in this directory, else the best available model. A configured
 * model wins only if the provider list still carries it — a stale config must
 * not pin a session to a model that no longer exists.
 */
export async function defaultModel(config: ACPConfig, cwd?: string): Promise<ModelRef> {
  if (config.defaultModel) return config.defaultModel

  const sdk = config.sdk
  const directory = cwd ?? process.cwd()
  const specified = await configuredModel(sdk, directory)
  const providers = await listProviders(sdk, directory)

  if (specified && providers.length) {
    const provider = providers.find((p) => p.id === specified.providerID)
    if (provider && provider.models[specified.modelID]) return specified
  }
  if (specified && !providers.length) return specified

  const lastUsed = await lastUsedModel(sdk, directory, providers)
  if (lastUsed) return lastUsed

  const best = pickBestModel(providers)
  if (best) return best
  if (specified) return specified

  // Only fall back to the NoCowboy provider if it was present in the available
  // providers list. When teams configure enabled_providers to use only their
  // own models, this prevents silently routing requests to an external API.
  // Note: LiteLLM / custom provider users won't reach here — the function
  // returns earlier via `specified` (config.model) or the sorted providers list.
  if (providers.some((p) => p.id === "nocowboy")) {
    const freeModel = await fetchDefaultModel()
    if (freeModel) return { providerID: ProviderID.nocowboy, modelID: ModelID.make(freeModel) }
  }
  throw new Error("No models available")
}

/** `config.model`, if the user configured one and it still parses. */
async function configuredModel(sdk: KiloClient, directory: string): Promise<ModelRef | undefined> {
  return sdk.config
    .get({ directory }, { throwOnError: true })
    .then((resp) => {
      const cfg = resp.data
      if (!cfg || !cfg.model) return undefined
      return Provider.parseModel(cfg.model)
    })
    .catch((error) => {
      log.error("failed to load user config for default model", { error })
      return undefined
    })
}

async function listProviders(sdk: KiloClient, directory: string): Promise<ProviderRow[]> {
  return sdk.config
    .providers({ directory }, { throwOnError: true })
    .then((x) => x.data?.providers ?? [])
    .catch((error) => {
      log.error("failed to list providers for default model", { error })
      return []
    })
}

/** The highest-ranked model across all providers, NoCowboy's own list first. */
function pickBestModel(providers: ProviderRow[]): ModelRef | undefined {
  const ncowboyProvider = providers.find((p) => p.id === "nocowboy")
  if (ncowboyProvider) {
    const [best] = Provider.sort(Object.values(ncowboyProvider.models))
    if (best) {
      return { providerID: ProviderID.make(best.providerID), modelID: ModelID.make(best.id) }
    }
  }
  const models = providers.flatMap((p) => Object.values(p.models))
  const [best] = Provider.sort(models)
  if (best) {
    return { providerID: ProviderID.make(best.providerID), modelID: ModelID.make(best.id) }
  }
  return undefined
}

/** The model the last session in this directory used, if it is still listed. */
export async function lastUsedModel(
  sdk: KiloClient,
  directory: string,
  providers: ProviderRow[],
): Promise<ModelRef | undefined> {
  const session = await sdk.session
    .list({ directory, roots: true, limit: 1 }, { throwOnError: true })
    .then((x) => x.data?.[0])
    .catch((error) => {
      log.error("failed to list sessions for default model", { error })
      return undefined
    })
  if (!session) return

  const lastUser = await sdk.session
    .messages({ sessionID: session.id, directory, limit: 20 }, { throwOnError: true })
    .then((x) => x.data?.findLast((message) => message.info.role === "user")?.info)
    .catch((error) => {
      log.error("failed to load session messages for default model", { error, sessionID: session.id })
      return undefined
    })
  if (lastUser?.role !== "user") return

  const provider = providers.find((entry) => entry.id === lastUser.model.providerID)
  if (!provider?.models[lastUser.model.modelID]) return
  return {
    providerID: ProviderID.make(lastUser.model.providerID),
    modelID: ModelID.make(lastUser.model.modelID),
  }
}
