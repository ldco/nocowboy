/**
 * Model capability lookup for the audit policy.
 *
 * A policy that assigns a text-only model to visual audit is a silent quality
 * failure, so the resolver needs to know whether a model can read images. The
 * runtime truth is the models.dev catalog plus the project's own provider model
 * declarations; tests use a static table. Both answer the same question:
 *
 *   - `modalities.input` is authoritative when a model declares it;
 *   - otherwise `attachment: true` is the explicit opt-in (custom models have
 *     no modalities, and are text-only unless they say otherwise).
 *
 * Unknown (a model neither catalogs nor configures) is NOT "text-only": it is
 * unknown, and the resolver treats it as unavailable rather than guessing.
 */

export interface ModelCapability {
  /** Image input supported. */
  image: boolean
  /** Catalog release date when known. */
  version?: string
  /** The provider may train on prompts sent to this model. */
  mayTrainOnPrompts?: boolean
}

export type CapabilitySource = (ref: { providerID: string; modelID: string }) => ModelCapability | undefined

/** Minimal shape of a models.dev catalog entry (structural; no core import). */
export interface CatalogModel {
  id?: string
  release_date?: string
  attachment?: boolean
  modalities?: { input?: readonly string[] }
  mayTrainOnYourPrompts?: boolean
}

export interface Catalog {
  [providerID: string]: { models?: Record<string, CatalogModel> } | undefined
}

export interface ConfiguredModel {
  attachment?: boolean
  modalities?: { input?: readonly string[] }
}

export interface ConfiguredProviders {
  provider?: Record<string, { models?: Record<string, ConfiguredModel> } | undefined>
}

function imageOf(model: { attachment?: boolean; modalities?: { input?: readonly string[] } } | undefined): boolean {
  if (!model) return false
  const input = model.modalities?.input
  if (input) return input.includes("image")
  return model.attachment === true
}

/** Build a capability source from the catalog and the project's model declarations. */
export function capabilitiesFrom(catalog: Catalog, config: ConfiguredProviders = {}): CapabilitySource {
  return (ref) => {
    const fromCatalog = catalog[ref.providerID]?.models?.[ref.modelID]
    const fromConfig = config.provider?.[ref.providerID]?.models?.[ref.modelID]
    if (!fromCatalog && !fromConfig) return undefined
    return {
      image: imageOf(fromCatalog) || imageOf(fromConfig),
      ...(fromCatalog?.release_date ? { version: fromCatalog.release_date } : {}),
      ...(fromCatalog?.mayTrainOnYourPrompts === true ? { mayTrainOnPrompts: true } : {}),
    }
  }
}

/** Static table keyed by `provider/model`; the test seam. */
export function staticCapabilities(table: Record<string, ModelCapability>): CapabilitySource {
  return (ref) => table[`${ref.providerID}/${ref.modelID}`]
}

/** No catalog: every model is unknown (never silently assumed capable). */
export const NO_CAPABILITIES: CapabilitySource = () => undefined
