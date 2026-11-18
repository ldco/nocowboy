// Field builders for a configured model: api, capabilities, cost, limits and
// the metadata that a config record may partially override.

import type * as ModelsDev from "../models"
import type { Model } from "../info"
import type { Info as ConfigProvider } from "@/config/provider"

export type ConfigModel = NonNullable<NonNullable<ConfigProvider["models"]>[string]>
export type ConfigProviderInfo = ConfigProvider

export function configInput(modalities: string[] | undefined, existing: Model["capabilities"]["input"] | undefined) {
  return {
    text: modalities?.includes("text") ?? existing?.text ?? true,
    audio: modalities?.includes("audio") ?? existing?.audio ?? false,
    image: modalities?.includes("image") ?? existing?.image ?? false,
    video: modalities?.includes("video") ?? existing?.video ?? false,
    pdf: modalities?.includes("pdf") ?? existing?.pdf ?? false,
  }
}

export function configOutput(modalities: string[] | undefined, existing: Model["capabilities"]["output"] | undefined) {
  return {
    text: modalities?.includes("text") ?? existing?.text ?? true,
    audio: modalities?.includes("audio") ?? existing?.audio ?? false,
    image: modalities?.includes("image") ?? existing?.image ?? false,
    video: modalities?.includes("video") ?? existing?.video ?? false,
    pdf: modalities?.includes("pdf") ?? existing?.pdf ?? false,
  }
}

/** A config-only OpenAI-compatible DeepSeek model speaks `reasoning_content`. */
export function configInterleaved(
  model: ConfigModel,
  existing: Model | undefined,
  apiNpm: string,
  apiID: string,
): Model["capabilities"]["interleaved"] {
  if (model?.interleaved !== undefined) return model.interleaved
  if (existing) return existing.capabilities.interleaved
  return apiNpm === "@ai-sdk/openai-compatible" && apiID.includes("deepseek") ? { field: "reasoning_content" } : false
}

export function configCost(model: ConfigModel, existing: Model | undefined): Model["cost"] {
  return {
    input: model?.cost?.input ?? existing?.cost?.input ?? 0,
    output: model?.cost?.output ?? existing?.cost?.output ?? 0,
    cache: {
      read: model?.cost?.cache_read ?? existing?.cost?.cache.read ?? 0,
      write: model?.cost?.cache_write ?? existing?.cost?.cache.write ?? 0,
    },
  }
}

/** Model api descriptor: id, sdk package and base url. */
export function configApi(args: {
  model: ConfigModel
  provider: ConfigProvider
  existing: Model | undefined
  apiID: string
  apiNpm: string
  catalog: ModelsDev.Provider | undefined
}): Model["api"] {
  const { model, provider, existing, apiID, apiNpm, catalog } = args
  return {
    id: apiID,
    npm: apiNpm,
    url: model.provider?.api ?? provider?.api ?? existing?.api.url ?? catalog?.api ?? "",
  }
}

export function configLimit(model: ConfigModel, existing: Model | undefined): Model["limit"] {
  return {
    context: model.limit?.context ?? existing?.limit?.context ?? 0,
    input: model.limit?.input ?? existing?.limit?.input,
    output: model.limit?.output ?? existing?.limit?.output ?? 0,
  }
}

export function configCapabilities(
  model: ConfigModel,
  existing: Model | undefined,
  apiNpm: string,
  apiID: string,
): Model["capabilities"] {
  return {
    temperature: model.temperature ?? existing?.capabilities.temperature ?? false,
    reasoning: model.reasoning ?? existing?.capabilities.reasoning ?? false,
    attachment: model.attachment ?? existing?.capabilities.attachment ?? false,
    toolcall: model.tool_call ?? existing?.capabilities.toolcall ?? true,
    input: configInput(model.modalities?.input, existing?.capabilities.input),
    output: configOutput(model.modalities?.output, existing?.capabilities.output),
    interleaved: configInterleaved(model, existing, apiNpm, apiID),
  }
}

/** Status, family and release date, overridable per model. */
export function configMeta(model: ConfigModel, existing: Model | undefined) {
  return {
    status: model.status ?? existing?.status ?? "active",
    family: model.family ?? existing?.family ?? "",
    release_date: model.release_date ?? existing?.release_date ?? "",
  }
}
