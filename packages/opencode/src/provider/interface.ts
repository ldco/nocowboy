// The service contract of the provider module: what callers can ask for.

import type { Effect } from "effect"
import type { Context } from "effect"
import type { LanguageModelV3, TranscriptionModelV3 } from "@ai-sdk/provider"
import type { ProviderID, ModelID } from "./schema"
import type { Info, Model } from "./info"
import type { ModelNotFoundError } from "./errors"

export interface Interface {
  readonly list: () => Effect.Effect<Record<ProviderID, Info>>
  /**
   * The models.dev catalog, projected once per instance. Callers that need
   * every provider (the `/provider` list, model suggestions) share this
   * instead of rebuilding the projection on each request.
   */
  readonly catalog: () => Effect.Effect<Record<ProviderID, Info>>
  readonly getProvider: (providerID: ProviderID) => Effect.Effect<Info>
  readonly getModel: (providerID: ProviderID, modelID: ModelID) => Effect.Effect<Model, ModelNotFoundError>
  readonly getLanguage: (model: Model) => Effect.Effect<LanguageModelV3, ModelNotFoundError>
  readonly getTranscription: (model: Model) => Effect.Effect<TranscriptionModelV3, ModelNotFoundError>
  readonly closest: (
    providerID: ProviderID,
    query: string[],
  ) => Effect.Effect<{ providerID: ProviderID; modelID: string } | undefined>
  readonly getSmallModel: (providerID: ProviderID) => Effect.Effect<Model | undefined, ModelNotFoundError>
  readonly defaultModel: () => Effect.Effect<{ providerID: ProviderID; modelID: ModelID }>
}
