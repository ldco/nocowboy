// The read side of the provider service: list, lookups by id, the language and
// transcription accessors, and the closest-id search. All of it projects from
// the per-instance state prepared by init.

import fuzzysort from "fuzzysort"
import { Effect } from "effect"
import { InstanceState } from "@/effect/instance-state"
import { EffectPromise } from "@/effect/promise"
import { NoSuchModelError } from "ai"
import type { Env } from "../env"
import type { RuntimeFlags } from "@/effect/runtime-flags"
import { ModelID, ProviderID } from "./schema"
import type { Model } from "./info"
import { ModelNotFoundError } from "./errors"
import { modelSuggestions } from "./suggest"
import { transcriptionAccessors } from "./helpers"
import { resolveSDK } from "./sdk"
import type { State } from "./init/context"

/** Lookup a provider that the instance state already resolved. */
export function providerGetter(state: InstanceState<State>) {
  return Effect.fn("Provider.getProvider")((providerID: ProviderID) =>
    InstanceState.use(state, (s) => s.providers[providerID]),
  )
}

/** Lookup a model, reporting near misses from the live provider and the catalog. */
export function modelGetter(state: InstanceState<State>, runtimeFlags: RuntimeFlags.Info) {
  return Effect.fn("Provider.getModel")(function* (providerID: ProviderID, modelID: ModelID) {
    const s = yield* InstanceState.get(state)
    const provider = s.providers[providerID]
    if (!provider) {
      const catalogProvider = s.project(providerID)
      const suggestions = catalogProvider
        ? modelSuggestions(catalogProvider, modelID, runtimeFlags.enableExperimentalModels)
        : fuzzysort
            .go(providerID, [...new Set([...s.catalogIDs, ...Object.keys(s.providers)])], {
              limit: 3,
              threshold: -10000,
            })
            .map((m) => m.target)
      const empty = false
      return yield* new ModelNotFoundError({ providerID, modelID, suggestions, modelsEmpty: empty })
    }

    const info = provider.models[modelID]
    if (!info) {
      const current = modelSuggestions(provider, modelID, runtimeFlags.enableExperimentalModels)
      const suggestions = current.length
        ? current
        : modelSuggestions(s.project(providerID), modelID, runtimeFlags.enableExperimentalModels)
      const empty = Object.keys(provider.models).length === 0
      return yield* new ModelNotFoundError({ providerID, modelID, suggestions, modelsEmpty: empty })
    }
    return info
  })
}

/** Resolve (and cache) the AI SDK language model behind a provider model. */
export function languageGetter(state: InstanceState<State>, env: Env.Interface) {
  return Effect.fn("Provider.getLanguage")(function* (model: Model) {
    const s = yield* InstanceState.get(state)
    const envs = yield* env.all()
    const key = `${model.providerID}/${model.id}`
    if (s.models.has(key)) return s.models.get(key)!

    const provider = s.providers[model.providerID]
    return yield* EffectPromise.refineRejection(
      async () => {
        const sdk = await resolveSDK(model, s, envs)
        const language = s.modelLoaders[model.providerID]
          ? await s.modelLoaders[model.providerID](sdk, model.api.id, {
              ...provider.options,
              ...model.options,
            })
          : sdk.languageModel(model.api.id)
        s.models.set(key, language)
        return language
      },
      (cause) =>
        cause instanceof NoSuchModelError
          ? new ModelNotFoundError({ modelID: model.id, providerID: model.providerID, cause })
          : undefined,
    )
  })
}

/** Resolve (and cache) the AI SDK transcription model behind a provider model. */
export function transcriptionGetter(state: InstanceState<State>, env: Env.Interface) {
  return Effect.fn("Provider.getTranscription")(function* (model: Model) {
    const s = yield* InstanceState.get(state)
    const envs = yield* env.all()
    const key = `${model.providerID}/${model.id}`
    const cached = s.transcriptions.get(key)
    if (cached) return cached

    return yield* EffectPromise.refineRejection(
      async () => {
        const sdk = await resolveSDK(model, s, envs)
        const sdkRecord = transcriptionAccessors(sdk)
        // `transcriptionModel` is the ProviderV3 name; some AI SDK providers
        // still expose the shorter `transcription` accessor.
        const load = sdkRecord.transcriptionModel?.bind(sdk) ?? sdkRecord.transcription?.bind(sdk)
        if (!load) {
          throw new NoSuchModelError({ modelId: model.api.id, modelType: "transcriptionModel" })
        }
        const transcription = load(model.api.id)
        s.transcriptions.set(key, transcription)
        return transcription
      },
      (cause) =>
        cause instanceof NoSuchModelError
          ? new ModelNotFoundError({ modelID: model.id, providerID: model.providerID, cause })
          : undefined,
    )
  })
}

/** First model of a provider whose id contains one of the query strings. */
export function closestGetter(state: InstanceState<State>) {
  return Effect.fn("Provider.closest")(function* (providerID: ProviderID, query: string[]) {
    const s = yield* InstanceState.get(state)
    const provider = s.providers[providerID]
    if (!provider) return undefined
    for (const item of query) {
      for (const modelID of Object.keys(provider.models)) {
        if (modelID.includes(item)) return { providerID, modelID }
      }
    }
    return undefined
  })
}

export function serviceMethods(deps: {
  state: InstanceState<State>
  env: Env.Interface
  runtimeFlags: RuntimeFlags.Info
}) {
  return {
    getProvider: providerGetter(deps.state),
    getModel: modelGetter(deps.state, deps.runtimeFlags),
    getLanguage: languageGetter(deps.state, deps.env),
    getTranscription: transcriptionGetter(deps.state, deps.env),
    closest: closestGetter(deps.state),
  }
}
