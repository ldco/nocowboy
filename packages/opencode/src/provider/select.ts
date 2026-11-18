// Picking a model without being told which one: the small-model priority list
// (with Bedrock cross-region handling) and the default model from config, the
// recent-model file or the first available provider.

import path from "path"
import { Effect } from "effect"
import { Global } from "@nocowboy/core/global"
import { InstanceState } from "@/effect/instance-state"
import { isRecord } from "@/util/record"
import { ncowboySmallModelPriority } from "@/nocowboy/provider/provider"
import { ModelID, ProviderID } from "./schema"
import { parseModel, sort } from "./helpers"
import type { Config } from "@/config/config"
import type { AppFileSystem } from "@nocowboy/core/filesystem"
import type { Info, Model } from "./info"
import type { State } from "./init/context"
import { ModelNotFoundError } from "./errors"

type Recent = { providerID: ProviderID; modelID: ModelID }

const CROSS_REGION_PREFIXES = ["global.", "us.", "eu."]

/** The small-model candidates for a provider, most-preferred first. */
function smallModelPriority(providerID: ProviderID): string[] {
  let priority = [
    "claude-haiku-4-5",
    "claude-haiku-4.5",
    "3-5-haiku",
    "3.5-haiku",
    "gemini-3-flash",
    "gemini-2.5-flash",
    "gpt-5-nano",
  ]
  if (providerID.startsWith("nocowboy")) priority = ["gpt-5-nano"]
  if (providerID.startsWith("github-copilot")) priority = ["gpt-5-mini", "claude-haiku-4.5", ...priority]
  return ncowboySmallModelPriority(providerID) ?? priority
}

/** Bedrock lists every model under region prefixes: global first, then the
 *  configured region's prefix, then the unprefixed id. */
function pickBedrock(provider: Info, item: string): Model | undefined {
  const candidates = Object.keys(provider.models).filter((m) => m.includes(item))
  const globalMatch = candidates.find((m) => m.startsWith("global."))
  if (globalMatch) return provider.models[globalMatch]

  const region = provider.options?.region
  if (region) {
    const regionPrefix = region.split("-")[0]
    if (regionPrefix === "us" || regionPrefix === "eu") {
      const regionalMatch = candidates.find((m) => m.startsWith(`${regionPrefix}.`))
      if (regionalMatch) return provider.models[regionalMatch]
    }
  }

  const unprefixed = candidates.find((m) => !CROSS_REGION_PREFIXES.some((p) => m.startsWith(p)))
  return unprefixed ? provider.models[unprefixed] : undefined
}

/** First model of the provider matching any priority entry. */
function pickSmallModel(provider: Info, providerID: ProviderID): Model | undefined {
  for (const item of smallModelPriority(providerID)) {
    if (providerID === ProviderID.amazonBedrock) {
      const match = pickBedrock(provider, item)
      if (match) return match
      continue
    }
    for (const model of Object.keys(provider.models)) {
      if (model.includes(item)) return provider.models[model]
    }
  }
  return undefined
}

/** The recent-model list from the state file, tolerant of a missing or stale file. */
function readRecentModels(fs: AppFileSystem.Interface) {
  return fs.readJson(path.join(Global.Path.state, "model.json")).pipe(
    Effect.map((x): Recent[] => {
      if (!isRecord(x) || !Array.isArray(x.recent)) return []
      return x.recent.flatMap((item) => {
        if (!isRecord(item)) return []
        if (typeof item.providerID !== "string") return []
        if (typeof item.modelID !== "string") return []
        return [{ providerID: ProviderID.make(item.providerID), modelID: ModelID.make(item.modelID) }]
      })
    }),
    Effect.catch(() => Effect.succeed([] as Recent[])),
  )
}

export function smallModelGetter(deps: {
  state: InstanceState<State>
  config: Config.Interface
  getModel: (providerID: ProviderID, modelID: ModelID) => Effect.Effect<Model, ModelNotFoundError>
}) {
  return Effect.fn("Provider.getSmallModel")(function* (providerID: ProviderID) {
    const cfg = yield* deps.config.get()

    if (cfg.small_model) {
      const parsed = parseModel(cfg.small_model)
      return yield* deps.getModel(parsed.providerID, parsed.modelID).pipe(
        Effect.catchTag("ProviderModelNotFoundError", () => Effect.succeed(undefined)),
      )
    }

    const s = yield* InstanceState.get(deps.state)
    const provider = s.providers[providerID]
    if (!provider) return undefined

    const match = pickSmallModel(provider, providerID)
    if (match) return match

    const fallback = s.providers[ProviderID.make("nocowboy")]
    if (fallback?.models["nocowboy-auto/small"]) {
      return yield* deps.getModel(ProviderID.make("nocowboy"), ModelID.make("nocowboy-auto/small"))
    }

    return undefined
  })
}

export function defaultModelGetter(deps: { state: InstanceState<State>; config: Config.Interface; fs: AppFileSystem.Interface }) {
  return Effect.fn("Provider.defaultModel")(function* () {
    const cfg = yield* deps.config.get()
    if (cfg.model) return parseModel(cfg.model)

    const s = yield* InstanceState.get(deps.state)
    const recent = yield* readRecentModels(deps.fs)
    for (const entry of recent) {
      const provider = s.providers[entry.providerID]
      if (!provider) continue
      if (!provider.models[entry.modelID]) continue
      return { providerID: entry.providerID, modelID: entry.modelID }
    }

    const provider = Object.values(s.providers).find(
      (p) => !cfg.provider || Object.keys(cfg.provider).includes(p.id),
    )
    if (!provider) throw new Error("no providers found")
    const [model] = sort(Object.values(provider.models))
    if (!model) throw new Error("no models found")
    return { providerID: provider.id, modelID: model.id }
  })
}

export function selectMethods(deps: {
  state: InstanceState<State>
  config: Config.Interface
  fs: AppFileSystem.Interface
  getModel: (providerID: ProviderID, modelID: ModelID) => Effect.Effect<Model, ModelNotFoundError>
}) {
  return {
    getSmallModel: smallModelGetter(deps),
    defaultModel: defaultModelGetter(deps),
  }
}
