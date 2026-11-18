// The read-only models.dev projection: one provider record and its models,
// built without touching the shared catalog.

import { mapValues, mergeDeep } from "remeda"
import * as ModelsDev from "./models"
import * as ProviderTransform from "./transform"
import { ModelID, ProviderID } from "./schema"
import type { Info, Model } from "./info"
import { patchModelsDevModel as patchKiloModel } from "@/nocowboy/provider/provider"

function cost(c: ModelsDev.Model["cost"]): Model["cost"] {
  const result: Model["cost"] = {
    input: c?.input ?? 0,
    output: c?.output ?? 0,
    cache: {
      read: c?.cache_read ?? 0,
      write: c?.cache_write ?? 0,
    },
  }
  if (c?.tiers) {
    result.tiers = c.tiers.map((item) => ({
      input: item.input,
      output: item.output,
      cache: {
        read: item.cache_read ?? 0,
        write: item.cache_write ?? 0,
      },
      tier: item.tier,
    }))
  }
  if (c?.context_over_200k) {
    result.experimentalOver200K = {
      cache: {
        read: c.context_over_200k.cache_read ?? 0,
        write: c.context_over_200k.cache_write ?? 0,
      },
      input: c.context_over_200k.input,
      output: c.context_over_200k.output,
    }
  }
  return result
}

/** Input/output modalities as the capabilities record wants them. */
function modalities(list: readonly string[] | undefined) {
  return {
    text: list?.includes("text") ?? false,
    audio: list?.includes("audio") ?? false,
    image: list?.includes("image") ?? false,
    video: list?.includes("video") ?? false,
    pdf: list?.includes("pdf") ?? false,
  }
}

function capabilities(model: ModelsDev.Model): Model["capabilities"] {
  return {
    temperature: model.temperature ?? false,
    reasoning: model.reasoning ?? false,
    attachment: model.attachment ?? false,
    toolcall: model.tool_call ?? true,
    input: modalities(model.modalities?.input),
    output: modalities(model.modalities?.output),
    interleaved: model.interleaved ?? false,
  }
}

function fromModelsDevModel(provider: ModelsDev.Provider, model: ModelsDev.Model): Model {
  const base: Model = {
    id: ModelID.make(model.id),
    providerID: ProviderID.make(provider.id),
    name: model.name,
    family: model.family,
    api: {
      id: model.id,
      url: model.provider?.api ?? provider.api ?? "",
      npm: model.provider?.npm ?? provider.npm ?? "@ai-sdk/openai-compatible",
    },
    status: model.status ?? "active",
    headers: {},
    options: {},
    cost: cost(model.cost),
    limit: {
      context: model.limit.context,
      input: model.limit.input,
      output: model.limit.output,
    },
    capabilities: capabilities(model),
    release_date: model.release_date ?? "",
    variants: {},
  }
  Object.assign(base, patchKiloModel(provider.id, model))

  return {
    ...base,
    variants: mapValues(ProviderTransform.variants(base), (v) => v),
  }
}

/** A variant record declared by `model.experimental.modes`. */
function experimentalMode(provider: ModelsDev.Provider, model: ModelsDev.Model, mode: string, opts: any): Model {
  const base = fromModelsDevModel(provider, model)
  return {
    ...base,
    id: ModelID.make(`${model.id}-${mode}`),
    name: `${model.name} ${mode[0].toUpperCase()}${mode.slice(1)}`,
    cost: opts.cost ? mergeDeep(base.cost, cost(opts.cost)) : base.cost,
    options: opts.provider?.body
      ? Object.fromEntries(
          Object.entries(opts.provider.body).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), v]),
        )
      : base.options,
    headers: opts.provider?.headers ?? base.headers,
  }
}

export function fromModelsDevProvider(provider: ModelsDev.Provider): Info {
  const models: Record<string, Model> = {}
  for (const [key, model] of Object.entries(provider.models)) {
    models[key] = fromModelsDevModel(provider, model)
    for (const [mode, opts] of Object.entries(model.experimental?.modes ?? {})) {
      models[`${model.id}-${mode}`] = experimentalMode(provider, model, mode, opts)
    }
  }
  return {
    id: ProviderID.make(provider.id),
    source: "custom",
    name: provider.name,
    description: provider.description,
    env: [...(provider.env ?? [])],
    options: {},
    models,
  }
}
