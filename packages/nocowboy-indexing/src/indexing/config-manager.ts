import type { EmbedderProvider } from "./interfaces/manager"
import type { CodeIndexConfig, PreviousConfigSnapshot } from "./interfaces/config"
import { DEFAULT_SEARCH_MIN_SCORE, DEFAULT_MAX_SEARCH_RESULTS, DEFAULT_VECTOR_STORE } from "./constants"
import { getDefaultModelId, getModelDimension, getModelScoreThreshold } from "./model-registry"
import { isEmbeddingProfileEqual, resolveEmbeddingProfile } from "./embedding-profile"
import { orEmpty, parseModelDimension, resolveProviderOptions, type IndexingConfigInput } from "./config-options"
export type { IndexingConfigInput }

/**
 * Manages configuration state and validation for the code indexing feature.
 *
 * RATIONALE: Replaced the legacy ContextProxy/getGlobalState/getSecret approach
 * with a plain IndexingConfigInput object supplied by the host. The manager
 * owns no storage; it only validates and projects the input into the shapes the
 * rest of the indexing engine expects.
 */
export class CodeIndexConfigManager {
  private enabled = false
  private embedderProvider: EmbedderProvider = "openai"
  private vectorStoreProvider: "qdrant" | "sqlite" = DEFAULT_VECTOR_STORE
  private modelId?: string
  private modelDimension?: number
  private kiloOptions?: { apiKey: string; baseUrl?: string; organizationId?: string }
  private openAiOptions?: { apiKey: string }
  private ollamaOptions?: { baseUrl: string; modelId?: string }
  private openAiCompatibleOptions?: { baseUrl: string; apiKey?: string }
  private geminiOptions?: { apiKey: string }
  private mistralOptions?: { apiKey: string }
  private vercelAiGatewayOptions?: { apiKey: string }
  private bedrockOptions?: { region: string; profile?: string }
  private openRouterOptions?: { apiKey: string; specificProvider?: string }
  private voyageOptions?: { apiKey: string }
  private qdrantUrl?: string = "http://localhost:6333"
  private qdrantApiKey?: string
  private searchMinScore?: number
  private searchMaxResults?: number
  private embeddingBatchSize?: number
  private scannerMaxBatchRetries?: number

  constructor(input: IndexingConfigInput) {
    this.applyInput(input)
  }

  /**
   * Applies new configuration input. Returns whether a restart is needed.
   */
  public loadConfiguration(input: IndexingConfigInput): { requiresRestart: boolean } {
    const snapshot = this.captureSnapshot()
    this.applyInput(input)
    const requiresRestart = this.doesConfigChangeRequireRestart(snapshot)
    return { requiresRestart }
  }

  private applyInput(input: IndexingConfigInput): void {
    this.enabled = input.enabled
    this.embedderProvider = input.embedderProvider
    this.vectorStoreProvider = input.vectorStoreProvider ?? DEFAULT_VECTOR_STORE
    this.qdrantUrl = input.qdrantUrl ?? "http://localhost:6333"
    this.qdrantApiKey = input.qdrantApiKey
    this.searchMinScore = input.searchMinScore
    this.searchMaxResults = input.searchMaxResults
    this.embeddingBatchSize = input.embeddingBatchSize
    this.scannerMaxBatchRetries = input.scannerMaxBatchRetries
    this.modelId = input.modelId
    this.modelDimension = parseModelDimension(input.modelDimension)
    const options = resolveProviderOptions(input)
    this.kiloOptions = options.kiloOptions
    this.openAiOptions = options.openAiOptions
    this.ollamaOptions = options.ollamaOptions
    this.openAiCompatibleOptions = options.openAiCompatibleOptions
    this.geminiOptions = options.geminiOptions
    this.mistralOptions = options.mistralOptions
    this.vercelAiGatewayOptions = options.vercelAiGatewayOptions
    this.bedrockOptions = options.bedrockOptions
    this.openRouterOptions = options.openRouterOptions
    this.voyageOptions = options.voyageOptions
  }

  private captureSnapshot(): PreviousConfigSnapshot {
    return {
      enabled: this.enabled,
      configured: this.isConfigured(),
      embedderProvider: this.embedderProvider,
      vectorStoreProvider: this.vectorStoreProvider,
      modelId: this.modelId,
      modelDimension: this.modelDimension,
      kiloApiKey: orEmpty(this.kiloOptions?.apiKey),
      kiloBaseUrl: orEmpty(this.kiloOptions?.baseUrl),
      kiloOrganizationId: orEmpty(this.kiloOptions?.organizationId),
      openAiKey: orEmpty(this.openAiOptions?.apiKey),
      ollamaBaseUrl: orEmpty(this.ollamaOptions?.baseUrl),
      openAiCompatibleBaseUrl: orEmpty(this.openAiCompatibleOptions?.baseUrl),
      openAiCompatibleApiKey: orEmpty(this.openAiCompatibleOptions?.apiKey),
      geminiApiKey: orEmpty(this.geminiOptions?.apiKey),
      mistralApiKey: orEmpty(this.mistralOptions?.apiKey),
      vercelAiGatewayApiKey: orEmpty(this.vercelAiGatewayOptions?.apiKey),
      bedrockRegion: orEmpty(this.bedrockOptions?.region),
      bedrockProfile: orEmpty(this.bedrockOptions?.profile),
      openRouterApiKey: orEmpty(this.openRouterOptions?.apiKey),
      openRouterSpecificProvider: orEmpty(this.openRouterOptions?.specificProvider),
      voyageApiKey: orEmpty(this.voyageOptions?.apiKey),
      qdrantUrl: orEmpty(this.qdrantUrl),
      qdrantApiKey: orEmpty(this.qdrantApiKey),
    }
  }

  public isConfigured(): boolean {
    // SQLite needs no remote URL; qdrant does
    const hasStore = this.vectorStoreProvider === "sqlite" || !!this.qdrantUrl
    const checks: Partial<Record<EmbedderProvider, () => boolean>> = {
      kilo: () => !!(this.kiloOptions?.apiKey && this.modelId && this.currentModelDimension),
      openai: () => !!this.openAiOptions?.apiKey,
      ollama: () => !!this.ollamaOptions?.baseUrl,
      "openai-compatible": () => !!this.openAiCompatibleOptions?.baseUrl,
      gemini: () => !!this.geminiOptions?.apiKey,
      mistral: () => !!this.mistralOptions?.apiKey,
      "vercel-ai-gateway": () => !!this.vercelAiGatewayOptions?.apiKey,
      bedrock: () => !!this.bedrockOptions?.region,
      openrouter: () => !!this.openRouterOptions?.apiKey,
      voyage: () => !!this.voyageOptions?.apiKey,
    }
    return hasStore && !!checks[this.embedderProvider]?.()
  }

  doesConfigChangeRequireRestart(prev: PreviousConfigSnapshot): boolean {
    const nowConfigured = this.isConfigured()

    const prevEnabled = prev.enabled ?? false
    const prevConfigured = prev.configured ?? false
    const prevProvider = prev.embedderProvider ?? "openai"

    // Enable/disable transitions
    if ((!prevEnabled || !prevConfigured) && this.enabled && nowConfigured) return true
    if (prevEnabled && !this.enabled) return true
    if ((!prevEnabled || !prevConfigured) && (!this.enabled || !nowConfigured)) return false
    if (!this.enabled) return false

    // Provider change
    if (prevProvider !== this.embedderProvider) return true

    // Vector store provider change
    if ((prev.vectorStoreProvider ?? DEFAULT_VECTOR_STORE) !== this.vectorStoreProvider) return true

    // Auth changes
    if ((prev.kiloApiKey ?? "") !== (this.kiloOptions?.apiKey ?? "")) return true
    if ((prev.kiloBaseUrl ?? "") !== (this.kiloOptions?.baseUrl ?? "")) return true
    if ((prev.kiloOrganizationId ?? "") !== (this.kiloOptions?.organizationId ?? "")) return true
    if ((prev.openAiKey ?? "") !== (this.openAiOptions?.apiKey ?? "")) return true
    if ((prev.ollamaBaseUrl ?? "") !== (this.ollamaOptions?.baseUrl ?? "")) return true
    if (
      (prev.openAiCompatibleBaseUrl ?? "") !== (this.openAiCompatibleOptions?.baseUrl ?? "") ||
      (prev.openAiCompatibleApiKey ?? "") !== (this.openAiCompatibleOptions?.apiKey ?? "")
    )
      return true
    if ((prev.geminiApiKey ?? "") !== (this.geminiOptions?.apiKey ?? "")) return true
    if ((prev.mistralApiKey ?? "") !== (this.mistralOptions?.apiKey ?? "")) return true
    if ((prev.vercelAiGatewayApiKey ?? "") !== (this.vercelAiGatewayOptions?.apiKey ?? "")) return true
    if (
      (prev.bedrockRegion ?? "") !== (this.bedrockOptions?.region ?? "") ||
      (prev.bedrockProfile ?? "") !== (this.bedrockOptions?.profile ?? "")
    )
      return true
    if ((prev.openRouterApiKey ?? "") !== (this.openRouterOptions?.apiKey ?? "")) return true
    if ((prev.openRouterSpecificProvider ?? "") !== (this.openRouterOptions?.specificProvider ?? "")) return true
    if ((prev.voyageApiKey ?? "") !== (this.voyageOptions?.apiKey ?? "")) return true

    // Qdrant connection changes
    if ((prev.qdrantUrl ?? "") !== (this.qdrantUrl ?? "") || (prev.qdrantApiKey ?? "") !== (this.qdrantApiKey ?? ""))
      return true

    if (this.hasEmbeddingProfileChanged(prevProvider, prev.modelId, prev.modelDimension)) return true

    return false
  }

  private hasEmbeddingProfileChanged(
    prevProvider: EmbedderProvider,
    prevModelId?: string,
    prevModelDimension?: number,
  ): boolean {
    const prev = resolveEmbeddingProfile(prevProvider, prevModelId, prevModelDimension)
    const cur = resolveEmbeddingProfile(this.embedderProvider, this.modelId, this.modelDimension)

    if (prev && cur) return !isEmbeddingProfileEqual(prev, cur)

    const prevId = prevModelId ?? getDefaultModelId(prevProvider)
    const curId = this.modelId ?? getDefaultModelId(this.embedderProvider)
    if (prevProvider === this.embedderProvider && prevId === curId) return false

    return true
  }

  public getConfig(): CodeIndexConfig {
    return {
      isConfigured: this.isConfigured(),
      embedderProvider: this.embedderProvider,
      vectorStoreProvider: this.vectorStoreProvider,
      modelId: this.modelId,
      modelDimension: this.modelDimension,
      kiloOptions: this.kiloOptions,
      openAiOptions: this.openAiOptions,
      ollamaOptions: this.ollamaOptions,
      openAiCompatibleOptions: this.openAiCompatibleOptions,
      geminiOptions: this.geminiOptions,
      mistralOptions: this.mistralOptions,
      vercelAiGatewayOptions: this.vercelAiGatewayOptions,
      bedrockOptions: this.bedrockOptions,
      openRouterOptions: this.openRouterOptions,
      voyageOptions: this.voyageOptions,
      qdrantUrl: this.qdrantUrl,
      qdrantApiKey: this.qdrantApiKey,
      searchMinScore: this.currentSearchMinScore,
      searchMaxResults: this.currentSearchMaxResults,
      embeddingBatchSize: this.currentEmbeddingBatchSize,
      scannerMaxBatchRetries: this.currentScannerMaxBatchRetries,
    }
  }

  public get isFeatureEnabled(): boolean {
    return this.enabled
  }

  public get isFeatureConfigured(): boolean {
    return this.isConfigured()
  }

  public get currentEmbedderProvider(): EmbedderProvider {
    return this.embedderProvider
  }

  public get qdrantConfig(): { url?: string; apiKey?: string } {
    return { url: this.qdrantUrl, apiKey: this.qdrantApiKey }
  }

  public get currentModelId(): string | undefined {
    return this.modelId
  }

  public get currentModelDimension(): number | undefined {
    if (this.modelDimension && this.modelDimension > 0) return this.modelDimension
    const id = this.modelId ?? getDefaultModelId(this.embedderProvider)
    return getModelDimension(this.embedderProvider, id)
  }

  public get currentSearchMinScore(): number {
    if (this.searchMinScore !== undefined) return this.searchMinScore
    const id = this.modelId ?? getDefaultModelId(this.embedderProvider)
    return getModelScoreThreshold(this.embedderProvider, id) ?? DEFAULT_SEARCH_MIN_SCORE
  }

  public get currentSearchMaxResults(): number {
    return this.searchMaxResults ?? DEFAULT_MAX_SEARCH_RESULTS
  }

  public get currentEmbeddingBatchSize(): number | undefined {
    return this.embeddingBatchSize
  }

  public get currentScannerMaxBatchRetries(): number | undefined {
    return this.scannerMaxBatchRetries
  }
}
