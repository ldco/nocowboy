// Model filtering: drop what this install may not show (disabled providers,
// blacklisted or alpha models) and settle the variant list for each model.

import { mapValues, mergeDeep, omit, pickBy } from "remeda"
import { ProviderID } from "../schema"
import * as ProviderTransform from "../transform"
import { log } from "../helpers"
import type { Info, Model } from "../info"
import type { InitContext } from "./context"

type ConfigProvider = NonNullable<InitContext["cfg"]["provider"]>[string]

/** Chat aliases that the built-in special handling owns; a custom provider may
 *  still support them. */
function reservedAlias(providerID: ProviderID, modelID: string) {
  if (
    modelID === "gpt-5-chat-latest" &&
    (providerID === ProviderID.openai ||
      providerID === ProviderID.githubCopilot ||
      providerID === ProviderID.openrouter)
  )
    return true
  return providerID === ProviderID.openrouter && modelID === "openai/gpt-5-chat"
}

/** Whether a model must not be listed for this install. */
function isHidden(
  providerID: ProviderID,
  modelID: string,
  model: Model,
  configProvider: ConfigProvider | undefined,
  enableExperimentalModels: boolean,
) {
  if (reservedAlias(providerID, modelID)) return true
  if (model.status === "alpha" && !enableExperimentalModels) return true
  if (model.status === "deprecated") return true
  if (configProvider?.blacklist?.includes(modelID)) return true
  if (configProvider?.whitelist && !configProvider.whitelist.includes(modelID)) return true
  return false
}

/** One model in place: drop it when hidden, otherwise settle its variants. */
function filterModel(
  providerID: ProviderID,
  provider: Info,
  modelID: string,
  model: Model,
  configProvider: ConfigProvider | undefined,
  enableExperimentalModels: boolean,
) {
  // Some providers populate only the alias; keep api.id total.
  model.api.id = model.api.id ?? model.id ?? modelID
  if (isHidden(providerID, modelID, model, configProvider, enableExperimentalModels)) {
    delete provider.models[modelID]
    return
  }
  if (!model.variants || Object.keys(model.variants).length === 0) {
    model.variants = mapValues(ProviderTransform.variants(model), (v) => v)
  }
  const configVariants = configProvider?.models?.[modelID]?.variants
  if (configVariants && model.variants) {
    model.variants = mapValues(
      pickBy(
        mergeDeep(model.variants, configVariants) as Record<string, { disabled?: boolean } | null | undefined>,
        (v): v is NonNullable<typeof v> => !!v && !v.disabled,
      ),
      (v) => omit(v, ["disabled"]),
    )
  }
}

export function filterModels(ctx: InitContext): void {
  for (const [id, provider] of Object.entries(ctx.providers)) {
    const providerID = ProviderID.make(id)
    if (!ctx.isProviderAllowed(providerID)) {
      delete ctx.providers[providerID]
      continue
    }

    const configProvider = ctx.cfg.provider?.[providerID]
    for (const [modelID, model] of Object.entries(provider.models)) {
      filterModel(providerID, provider, modelID, model, configProvider, ctx.runtimeFlags.enableExperimentalModels)
    }

    if (Object.keys(provider.models).length === 0) {
      delete ctx.providers[providerID]
      continue
    }

    log.info("found", { providerID })
  }
}
