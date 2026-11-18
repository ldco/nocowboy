// Config merge: the first pass builds each configured provider from the record
// (models, capabilities, cost, limits), the second re-applies name/env/options
// after plugins and custom loaders have run.

import { mapValues, mergeDeep, omit, pickBy } from "remeda"
import { iife } from "@/util/iife"
import { patchConfigModel as patchKiloConfigModel } from "@/nocowboy/provider/provider"
import * as ProviderTransform from "../transform"
import { ModelID, ProviderID } from "../schema"
import type { Model, Info } from "../info"
import type * as ModelsDev from "../models"
import type { Info as ConfigProvider } from "@/config/provider"
import {
  configApi,
  configCapabilities,
  configCost,
  configLimit,
  configMeta,
  type ConfigModel,
} from "./config-fields"
import type { Hooks } from "@nocowboy/plugin"
import type { Auth } from "../../auth"
import type { InitContext } from "./context"

/** Provider variants merged over the derived ones, disabled entries dropped. */
function enabledVariants(
  configured: ConfigModel["variants"],
  derived: Record<string, { disabled?: boolean } | null | undefined>,
) {
  const merged = mergeDeep(derived, configured ?? {}) as Record<string, { disabled?: boolean } | null | undefined>
  return mapValues(
    pickBy(merged, (v): v is NonNullable<typeof v> => !!v && !v.disabled),
    (v) => omit(v, ["disabled"]),
  )
}

/** One model record from config, falling back to the catalog projection. */
function configModel(args: {
  providerID: string
  modelID: string
  model: ConfigModel
  provider: ConfigProvider
  existing: Model | undefined
  catalog: ModelsDev.Provider | undefined
}): Model {
  const { providerID, modelID, model, provider, existing: existingModel, catalog } = args
  const apiID = model.id ?? existingModel?.api.id ?? modelID
  const apiNpm =
    model.provider?.npm ??
    provider.npm ??
    existingModel?.api.npm ??
    catalog?.npm ??
    "@ai-sdk/openai-compatible"
  const name = iife(() => {
    if (model.name) return model.name
    if (model.id && model.id !== modelID) return modelID
    return existingModel?.name ?? modelID
  })
  const parsed: Model = {
    id: ModelID.make(modelID),
    api: configApi({ model, provider, existing: existingModel, apiID, apiNpm, catalog }),
    ...configMeta(model, existingModel),
    name,
    providerID: ProviderID.make(providerID),
    capabilities: configCapabilities(model, existingModel, apiNpm, apiID),
    cost: configCost(model, existingModel),
    options: mergeDeep(existingModel?.options ?? {}, model.options ?? {}),
    limit: configLimit(model, existingModel),
    headers: mergeDeep(existingModel?.headers ?? {}, model.headers ?? {}),
    ...patchKiloConfigModel(model, existingModel),
  }
  parsed.variants = enabledVariants(model.variants, ProviderTransform.variants(parsed))
  return parsed
}

/** The config-only record for one provider, seeded from the catalog projection. */
function configProviderInfo(providerID: string, provider: ConfigProvider, existing: Info | undefined): Info {
  return {
    id: ProviderID.make(providerID),
    name: provider.name ?? existing?.name ?? providerID,
    env: provider.env ?? existing?.env ?? [],
    options: mergeDeep(existing?.options ?? {}, provider.options ?? {}),
    source: "config",
    // A fresh record: entries below are replaced from config and must
    // not be written into the shared projection.
    models: { ...(existing?.models ?? {}) },
  }
}

export function applyConfigProviders(ctx: InitContext): void {
  // extend the provider ctx.base from config
  for (const [providerID, provider] of Object.entries(ctx.cfg.provider ?? {})) {
    if (!provider) continue
    const parsed = configProviderInfo(providerID, provider, ctx.base(ProviderID.make(providerID)))

    for (const [modelID, model] of Object.entries(provider.models ?? {})) {
      if (!model) continue
      parsed.models[modelID] = configModel({
        providerID,
        modelID,
        model,
        provider,
        existing: parsed.models[model.id ?? modelID],
        catalog: ctx.modelsDev[providerID],
      })
    }
    ctx.owned.set(ProviderID.make(providerID), parsed)
  }
}

export function reapplyConfig(ctx: InitContext, auths: Record<string, Auth.Info>, plugins: Hooks[]): void {
  // load config - re-apply with updated data
  for (const [id, provider] of Object.entries(ctx.cfg.provider ?? {})) {
    if (!provider) continue
    const providerID = ProviderID.make(id)
    const oauth =
      auths[providerID]?.type === "oauth" && plugins.some((x) => x.auth?.provider === providerID && x.auth.loader)
    const partial: Partial<Info> = oauth ? {} : { source: "config" }
    if (provider.env) partial.env = provider.env
    if (provider.name) partial.name = provider.name
    if (provider.options) partial.options = provider.options
    ctx.mergeProvider(providerID, partial)
  }
}
