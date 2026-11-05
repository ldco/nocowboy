/**
 * Codebase Index Constants
 */
export const DEFAULT_VECTOR_STORE = "sqlite" as const

export const CODEBASE_INDEX_DEFAULTS = {
  MIN_SEARCH_RESULTS: 10,
  MAX_SEARCH_RESULTS: 200,
  DEFAULT_SEARCH_RESULTS: 50,
  SEARCH_RESULTS_STEP: 10,
  MIN_SEARCH_SCORE: 0,
  MAX_SEARCH_SCORE: 1,
  DEFAULT_SEARCH_MIN_SCORE: 0.4,
  SEARCH_SCORE_STEP: 0.05,
  MIN_EMBEDDING_BATCH_SIZE: 10,
  MAX_EMBEDDING_BATCH_SIZE: 200,
  DEFAULT_EMBEDDING_BATCH_SIZE: 60,
  EMBEDDING_BATCH_SIZE_STEP: 10,
  MIN_SCANNER_MAX_BATCH_RETRIES: 1,
  MAX_SCANNER_MAX_BATCH_RETRIES: 10,
  DEFAULT_SCANNER_MAX_BATCH_RETRIES: 3,
  SCANNER_MAX_BATCH_RETRIES_STEP: 1,
} as const

/**Parser */
export const MAX_BLOCK_CHARS = 1000
export const MIN_BLOCK_CHARS = 50
export const MIN_CHUNK_REMAINDER_CHARS = 200 // Minimum characters for the *next* chunk after a split
export const MAX_CHARS_TOLERANCE_FACTOR = 1.15 // 15% tolerance for max chars

/**Search */
export const DEFAULT_SEARCH_MIN_SCORE = CODEBASE_INDEX_DEFAULTS.DEFAULT_SEARCH_MIN_SCORE
export const DEFAULT_MAX_SEARCH_RESULTS = CODEBASE_INDEX_DEFAULTS.DEFAULT_SEARCH_RESULTS

/**File Watcher */
export const QDRANT_CODE_BLOCK_NAMESPACE = "f47ac10b-58cc-4372-a567-0e02b2c3d479"
export const MAX_FILE_SIZE_BYTES = 1 * 1024 * 1024 // 1MB

/**Directory Scanner */
export const MAX_LIST_FILES_LIMIT_CODE_INDEX = 50_000
export const BATCH_SEGMENT_THRESHOLD = 60 // Number of code segments to batch for embeddings/upserts
export const MAX_BATCH_RETRIES = 3
export const INITIAL_RETRY_DELAY_MS = 500
export const PARSING_CONCURRENCY = 10
export const MAX_PENDING_BATCHES = 20 // Maximum number of batches to accumulate before waiting

/**
 * Local embedders run on the user's machine (Ollama on CPU) and embed far slower
 * per segment than hosted APIs. A measured CPU-only run took ~104s for a
 * 60-segment batch, which collides with the 120s request timeout and makes a slow
 * but alive embedder look dead.
 *
 * Chosen remedy — bound the work per request, do not stretch the timeout:
 * capping the batch makes each request deterministic and finishes well inside a
 * flat budget on any hardware, while scaling the timeout only postpones the
 * failure and lets a genuinely wedged service hang the scan for minutes. Actual
 * throughput on fast local GPUs is unaffected in practice (a handful of extra
 * HTTP round-trips to localhost). Explicit user configuration
 * (indexing.embeddingBatchSize) always wins over this default.
 *
 * This is the first line of defence; the scanner additionally halves a batch that
 * still times out (see DirectoryScanner.processBatch).
 */
export const LOCAL_EMBEDDER_PROVIDERS = ["ollama"] as const
export const LOCAL_EMBEDDER_BATCH_SEGMENT_THRESHOLD = 20

export function getDefaultBatchSegmentThreshold(provider: string): number {
  return (LOCAL_EMBEDDER_PROVIDERS as readonly string[]).includes(provider)
    ? LOCAL_EMBEDDER_BATCH_SEGMENT_THRESHOLD
    : BATCH_SEGMENT_THRESHOLD
}

/**Manager Recovery */
export const MAX_MANAGER_RECOVERY_ATTEMPTS = 3
export const INITIAL_MANAGER_RECOVERY_DELAY_MS = 500

/**Embedder Validation */
/**
 * Startup probe budget. The probe is advisory: a timeout is classified as a
 * transient connectivity failure and indexing starts anyway (see
 * CodeIndexManager._recreateServices), so this bounds the wait rather than
 * deciding whether indexing is allowed to run.
 */
export const REMOTE_EMBEDDER_VALIDATION_TIMEOUT_MS = 10_000
export const REMOTE_EMBEDDER_VALIDATION_MAX_RETRIES = 0
export const OLLAMA_EMBEDDER_REQUEST_TIMEOUT_MS = 120_000

/**OpenAI Embedder */
export const MAX_BATCH_TOKENS = 100000
export const MAX_ITEM_TOKENS = 8191
export const BATCH_PROCESSING_CONCURRENCY = 10

/**Gemini Embedder */
export const GEMINI_MAX_ITEM_TOKENS = 2048

/**Managed Indexing */
export const MANAGED_MAX_CHUNK_CHARS = 1000
export const MANAGED_MIN_CHUNK_CHARS = 50
export const MANAGED_OVERLAP_LINES = 5
export const MANAGED_BATCH_SIZE = 60
export const MANAGED_FILE_WATCH_DEBOUNCE_MS = 500
export const MANAGED_MAX_CONCURRENT_FILES = 10
export const MANAGED_MAX_CONCURRENT_BATCHES = 50
