import type { EmbedderProvider } from "./interfaces/manager"

/**
 * Raw input fed to CodeIndexConfigManager from the host environment.
 * The host (CLI, extension, tests) builds this object and passes it in;
 * the config manager never reads storage or secrets directly.
 */
export interface IndexingConfigInput {
  enabled: boolean
  embedderProvider: EmbedderProvider
  vectorStoreProvider?: "qdrant" | "sqlite"
  modelId?: string
  modelDimension?: number
  qdrantUrl?: string
  qdrantApiKey?: string
  searchMinScore?: number
  searchMaxResults?: number
  embeddingBatchSize?: number
  scannerMaxBatchRetries?: number
  /** Admission ceiling for the process while indexing (host-side gate). */
  indexingMaxRssMb?: number
  /** Required free headroom below that ceiling (host-side gate). */
  indexingMinHeadroomMb?: number
  kiloApiKey?: string
  kiloBaseUrl?: string
  kiloOrganizationId?: string
  openAiKey?: string
  ollamaBaseUrl?: string
  openAiCompatibleBaseUrl?: string
  openAiCompatibleApiKey?: string
  geminiApiKey?: string
  mistralApiKey?: string
  vercelAiGatewayApiKey?: string
  bedrockRegion?: string
  bedrockProfile?: string
  openRouterApiKey?: string
  openRouterSpecificProvider?: string
  voyageApiKey?: string
}

export function orEmpty(value?: string): string {
  return value ?? ""
}

export function parseModelDimension(value: IndexingConfigInput["modelDimension"]): number | undefined {
  if (value === undefined || value === null) return undefined
  const dimension = Number(value)
  return !isNaN(dimension) && dimension > 0 ? dimension : undefined
}

function resolveApiKeyOptions(input: IndexingConfigInput) {
  return {
    kiloOptions: input.kiloApiKey
      ? { apiKey: input.kiloApiKey, baseUrl: input.kiloBaseUrl, organizationId: input.kiloOrganizationId }
      : undefined,
    openAiOptions: input.openAiKey ? { apiKey: input.openAiKey } : undefined,
    geminiOptions: input.geminiApiKey ? { apiKey: input.geminiApiKey } : undefined,
    mistralOptions: input.mistralApiKey ? { apiKey: input.mistralApiKey } : undefined,
    vercelAiGatewayOptions: input.vercelAiGatewayApiKey ? { apiKey: input.vercelAiGatewayApiKey } : undefined,
    voyageOptions: input.voyageApiKey ? { apiKey: input.voyageApiKey } : undefined,
  }
}

function resolveEndpointOptions(input: IndexingConfigInput) {
  const ollamaUrl = input.ollamaBaseUrl ?? (input.embedderProvider === "ollama" ? "http://localhost:11434" : undefined)
  return {
    ollamaOptions: ollamaUrl ? { baseUrl: ollamaUrl, modelId: input.modelId } : undefined,
    openAiCompatibleOptions: input.openAiCompatibleBaseUrl
      ? { baseUrl: input.openAiCompatibleBaseUrl, apiKey: input.openAiCompatibleApiKey?.trim() || undefined }
      : undefined,
    bedrockOptions: input.bedrockRegion
      ? { region: input.bedrockRegion, profile: input.bedrockProfile }
      : undefined,
    openRouterOptions: input.openRouterApiKey
      ? { apiKey: input.openRouterApiKey, specificProvider: input.openRouterSpecificProvider }
      : undefined,
  }
}

export function resolveProviderOptions(input: IndexingConfigInput) {
  return {
    ...resolveApiKeyOptions(input),
    ...resolveEndpointOptions(input),
  }
}
