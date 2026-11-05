/**
 * Interface for code index embedders.
 * This interface is implemented by both OpenAI and Ollama embedders.
 */
export interface IEmbedder {
  /**
   * Creates embeddings for the given texts.
   * @param texts Array of text strings to create embeddings for
   * @param model Optional model ID to use for embeddings
   * @returns Promise resolving to an EmbeddingResponse
   */
  createEmbeddings(texts: string[], model?: string): Promise<EmbeddingResponse>

  /**
   * Validates the embedder configuration by testing connectivity and credentials.
   * `transient` marks a connectivity/timeout/5xx/rate-limit failure that may
   * succeed later without the user changing configuration; the host must not
   * treat it as a permanent startup error.
   * @returns Promise resolving to validation result with success status and optional error message
   */
  validateConfiguration(): Promise<{ valid: boolean; error?: string; transient?: boolean }>

  get embedderInfo(): EmbedderInfo
}

export interface EmbeddingResponse {
  embeddings: number[][]
  usage?: {
    promptTokens: number
    totalTokens: number
  }
}

export type AvailableEmbedders =
  | "kilo"
  | "openai"
  | "ollama"
  | "openai-compatible"
  | "gemini"
  | "mistral"
  | "vercel-ai-gateway"
  | "bedrock"
  | "openrouter"
  | "voyage"

export interface EmbedderInfo {
  name: AvailableEmbedders
}
