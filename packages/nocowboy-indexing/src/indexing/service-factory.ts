import { createHash } from "crypto"
import type { Ignore } from "ignore"

import { getDefaultModelId } from "./model-registry"
import { resolveEmbeddingProfile } from "./embedding-profile"

import { OpenAiEmbedder } from "./embedders/openai"
import { KiloEmbedder } from "./embedders/kilo"
import { CodeIndexOllamaEmbedder } from "./embedders/ollama"
import { OpenAICompatibleEmbedder } from "./embedders/openai-compatible"
import { GeminiEmbedder } from "./embedders/gemini"
import { MistralEmbedder } from "./embedders/mistral"
import { VercelAiGatewayEmbedder } from "./embedders/vercel-ai-gateway"
import { BedrockEmbedder } from "./embedders/bedrock"
import { OpenRouterEmbedder } from "./embedders/openrouter"
import { VoyageEmbedder } from "./embedders/voyage"
import { QdrantVectorStore } from "./vector-store/qdrant-client"
import { SqliteVectorStore, type SqliteDatabase } from "./vector-store/sqlite-vector-store"
import { codeParser, DirectoryScanner, FileWatcher } from "./processors"
import type { ICodeParser, IEmbedder, IFileWatcher, IVectorStore } from "./interfaces"
import type { CodeIndexConfigManager } from "./config-manager"
import type { CacheManager } from "./cache-manager"
import type { IndexingTelemetryMeta, IndexingTelemetryReporter } from "./interfaces/telemetry"
import {
  DEFAULT_VECTOR_STORE,
  OLLAMA_EMBEDDER_REQUEST_TIMEOUT_MS,
  REMOTE_EMBEDDER_VALIDATION_TIMEOUT_MS,
  getDefaultBatchSegmentThreshold,
} from "./constants"
import {
  CONNECTION_FAILED_MESSAGE,
  isTransientConnectionError,
  isTransientValidationError,
} from "./shared/validation-helpers"
import { Log } from "../util/log"

const log = Log.create({ service: "indexing-factory" })

function timeout(provider: string): number {
  if (provider === "ollama") return OLLAMA_EMBEDDER_REQUEST_TIMEOUT_MS
  return REMOTE_EMBEDDER_VALIDATION_TIMEOUT_MS
}

/**
 * Factory class responsible for creating and configuring code indexing service dependencies.
 *
 * RATIONALE: Removed vscode.ExtensionContext, Package, RooIgnoreController, and
 * legacy vector-store manager inputs. All batch sizing, retry counts, vector-store
 * selection, and model selection now come from the injected CodeIndexConfigManager.
 */
export class CodeIndexServiceFactory {
  constructor(
    private readonly configManager: CodeIndexConfigManager,
    private readonly workspacePath: string,
    private readonly cacheManager: CacheManager,
    private readonly cacheDirectory: string,
    private readonly onTelemetry?: IndexingTelemetryReporter,
    private readonly sqliteDb?: SqliteDatabase,
  ) {}

  private getTelemetryMeta(): IndexingTelemetryMeta {
    const cfg = this.configManager.getConfig()
    return {
      provider: cfg.embedderProvider,
      vectorStore: cfg.vectorStoreProvider ?? DEFAULT_VECTOR_STORE,
      modelId: cfg.modelId,
    }
  }

  public createEmbedder(): IEmbedder {
    const config = this.configManager.getConfig()
    const provider = config.embedderProvider

    if (provider === "kilo") {
      if (!config.kiloOptions?.apiKey) throw new Error("Kilo API key is required for embedding.")
      if (!config.modelId) throw new Error("Kilo embedding model is required.")
      return new KiloEmbedder({
        apiKey: config.kiloOptions.apiKey,
        baseUrl: config.kiloOptions.baseUrl,
        organizationId: config.kiloOptions.organizationId,
        modelId: config.modelId,
        dimensions: config.modelDimension,
      })
    }
    if (provider === "openai") {
      if (!config.openAiOptions?.apiKey) throw new Error("OpenAI API key is required for embedding.")
      return new OpenAiEmbedder(config.openAiOptions.apiKey, config.modelId)
    }
    if (provider === "ollama") {
      if (!config.ollamaOptions?.baseUrl) throw new Error("Ollama base URL is required for embedding.")
      return new CodeIndexOllamaEmbedder(config.ollamaOptions.baseUrl, config.modelId, config.modelDimension)
    }
    if (provider === "openai-compatible") {
      if (!config.openAiCompatibleOptions?.baseUrl) throw new Error("OpenAI-compatible base URL is required.")
      return new OpenAICompatibleEmbedder(
        config.openAiCompatibleOptions.baseUrl,
        config.openAiCompatibleOptions.apiKey,
        config.modelId,
      )
    }
    if (provider === "gemini") {
      if (!config.geminiOptions?.apiKey) throw new Error("Gemini API key is required for embedding.")
      return new GeminiEmbedder(config.geminiOptions.apiKey, config.modelId)
    }
    if (provider === "mistral") {
      if (!config.mistralOptions?.apiKey) throw new Error("Mistral API key is required for embedding.")
      return new MistralEmbedder(config.mistralOptions.apiKey, config.modelId)
    }
    if (provider === "vercel-ai-gateway") {
      if (!config.vercelAiGatewayOptions?.apiKey)
        throw new Error("Vercel AI Gateway API key is required for embedding.")
      return new VercelAiGatewayEmbedder(config.vercelAiGatewayOptions.apiKey, config.modelId)
    }
    if (provider === "bedrock") {
      if (!config.bedrockOptions?.region) throw new Error("Bedrock region is required for embedding.")
      return new BedrockEmbedder(config.bedrockOptions.region, config.bedrockOptions.profile, config.modelId)
    }
    if (provider === "openrouter") {
      if (!config.openRouterOptions?.apiKey) throw new Error("OpenRouter API key is required for embedding.")
      return new OpenRouterEmbedder(
        config.openRouterOptions.apiKey,
        config.modelId,
        undefined,
        config.openRouterOptions.specificProvider,
        config.modelDimension,
      )
    }
    if (provider === "voyage") {
      if (!config.voyageOptions?.apiKey) throw new Error("Voyage API key is required for embedding.")
      return new VoyageEmbedder(config.voyageOptions.apiKey, config.modelId)
    }

    throw new Error(`Unsupported embedder provider: ${provider}`)
  }

  /**
   * Probe the embedder before indexing starts. A failed probe is only fatal for
   * a genuine configuration error: connectivity timeouts, 5xx and rate limits
   * are reported as `transient` so the caller can start indexing and let its
   * own retry policy recover instead of pinning the feature in an Error state
   * until the next process start.
   */
  public async validateEmbedder(
    embedder: IEmbedder,
  ): Promise<{ valid: boolean; error?: string; transient?: boolean }> {
    const ms = timeout(embedder.embedderInfo.name)
    let timer: ReturnType<typeof setTimeout> | undefined
    const wait = embedder.validateConfiguration()
    const fail = new Promise<{ valid: boolean; error?: string; transient?: boolean }>((resolve) => {
      timer = setTimeout(
        () =>
          resolve({
            valid: false,
            transient: true,
            error:
              embedder.embedderInfo.name === "ollama"
                ? "Connection to embedding service failed (timeout)"
                : CONNECTION_FAILED_MESSAGE,
          }),
        ms,
      )
    })

    try {
      log.info("validating embedder", { provider: embedder.embedderInfo.name })
      const result = await Promise.race([wait, fail])
      if (result.valid) {
        log.info("embedder validation succeeded", { provider: embedder.embedderInfo.name })
      }
      if (!result.valid) {
        log.warn("embedder validation failed", {
          provider: embedder.embedderInfo.name,
          error: result.error,
          transient: result.transient === true,
        })
      }
      return result
    } catch (err) {
      const error = err instanceof Error ? err.message : "Configuration validation error"
      log.error("embedder validation failed", { err })
      return {
        valid: false,
        error,
        transient: isTransientConnectionError(err) || isTransientValidationError(error),
      }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  public createVectorStore(workspacePath = this.workspacePath): IVectorStore {
    const config = this.configManager.getConfig()
    const profile = resolveEmbeddingProfile(config.embedderProvider, config.modelId, config.modelDimension)

    if (!profile || profile.dimension <= 0) {
      throw new Error(
        `Cannot determine vector dimension for model "${config.modelId ?? getDefaultModelId(config.embedderProvider)}" with provider "${config.embedderProvider}". ` +
          (config.embedderProvider === "openai-compatible"
            ? "Please set the model dimension explicitly."
            : "Check your model configuration."),
      )
    }

    if (config.vectorStoreProvider === "sqlite") {
      if (!this.sqliteDb) throw new Error("SQLite database is required for sqlite vector store.")
      // Embeddings are model-specific: vectors written by one model must never be
      // searched by another (e.g. after an automatic provider failover), so each
      // embedding profile gets its own table in the project's vectors.db.
      const table = `vectors_${createHash("sha256")
        .update(`${profile.provider}\n${profile.modelId}\n${profile.dimension}`)
        .digest("hex")
        .slice(0, 16)}`
      log.info("creating vector store", {
        provider: config.embedderProvider,
        vectorStore: "sqlite",
        model: profile.modelId,
        vectorSize: profile.dimension,
        table,
      })
      return new SqliteVectorStore(this.sqliteDb, table, profile.dimension)
    }

    if (!config.qdrantUrl) throw new Error("Qdrant URL is required.")
    log.info("creating vector store", {
      provider: config.embedderProvider,
      vectorStore: "qdrant",
      model: profile.modelId,
      vectorSize: profile.dimension,
    })
    return new QdrantVectorStore(workspacePath, config.qdrantUrl, profile.dimension, config.qdrantApiKey, profile)
  }

  public createDirectoryScanner(
    embedder: IEmbedder,
    vectorStore: IVectorStore,
    parser: ICodeParser,
    ignoreInstance: Ignore,
  ): DirectoryScanner {
    const config = this.configManager.getConfig()
    const meta = this.getTelemetryMeta()
    return new DirectoryScanner(
      embedder,
      vectorStore,
      parser,
      this.cacheManager,
      ignoreInstance,
      config.embeddingBatchSize ?? getDefaultBatchSegmentThreshold(config.embedderProvider),
      config.scannerMaxBatchRetries,
      this.onTelemetry,
      meta,
    )
  }

  public createFileWatcher(
    embedder: IEmbedder,
    vectorStore: IVectorStore,
    cacheManager: CacheManager,
    ignoreInstance: Ignore,
  ): IFileWatcher {
    const config = this.configManager.getConfig()
    const meta = this.getTelemetryMeta()
    return new FileWatcher(
      this.workspacePath,
      cacheManager,
      embedder,
      vectorStore,
      ignoreInstance,
      config.embeddingBatchSize ?? getDefaultBatchSegmentThreshold(config.embedderProvider),
      config.scannerMaxBatchRetries,
      this.onTelemetry,
      meta,
    )
  }

  public createServices(
    cacheManager: CacheManager,
    ignoreInstance: Ignore,
  ): {
    embedder: IEmbedder
    vectorStore: IVectorStore
    parser: ICodeParser
    scanner: DirectoryScanner
    fileWatcher: IFileWatcher
  } {
    if (!this.configManager.isFeatureConfigured) {
      throw new Error("Code indexing is not configured. Save your settings to start indexing.")
    }

    const config = this.configManager.getConfig()
    log.info("creating indexing services", {
      workspacePath: this.workspacePath,
      provider: config.embedderProvider,
      vectorStore: config.vectorStoreProvider,
      model: config.modelId ?? getDefaultModelId(config.embedderProvider),
      configured: config.isConfigured,
    })

    const embedder = this.createEmbedder()
    const vectorStore = this.createVectorStore()
    const parser = codeParser
    const scanner = this.createDirectoryScanner(embedder, vectorStore, parser, ignoreInstance)
    const fileWatcher = this.createFileWatcher(embedder, vectorStore, cacheManager, ignoreInstance)

    // Pre-load tree-sitter WASMs for languages detected in the project
    // instead of loading them one-at-a-time during scanning.
    codeParser.preloadProjectParsers(this.workspacePath).catch(() => {})

    log.info("indexing services created", {
      workspacePath: this.workspacePath,
      provider: embedder.embedderInfo.name,
    })

    return { embedder, vectorStore, parser, scanner, fileWatcher }
  }
}
