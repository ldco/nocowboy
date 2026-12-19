import { MAX_ITEM_TOKENS } from "../constants"
import { Log } from "../../util/log"

const log = Log.create({ service: "embedder-ollama" })

export function applyModelPrefix(texts: string[], queryPrefix: string | undefined): string[] {
  if (!queryPrefix) return texts
  return texts.map((text, index) => prefixText(text, index, queryPrefix))
}

function prefixText(text: string, index: number, queryPrefix: string): string {
  if (text.startsWith(queryPrefix)) return text
  const prefixedText = `${queryPrefix}${text}`
  const estimatedTokens = Math.ceil(prefixedText.length / 4)
  if (estimatedTokens > MAX_ITEM_TOKENS) {
    log.warn(`Text at index ${index} with prefix exceeds token limit (${estimatedTokens} > ${MAX_ITEM_TOKENS})`)
    return text
  }
  return prefixedText
}

export function throwOllamaEmbeddingError(error: unknown, baseUrl: string): never {
  if (isAbortError(error)) throw new Error("Connection to embedding service failed (timeout)")
  if (isConnectionError(error)) throw new Error(`Ollama service is not running at ${baseUrl}`)
  if (isHostNotFound(error)) throw new Error(`Ollama host not found at ${baseUrl}`)
  throw new Error(`Ollama embedding failed: ${formatError(error)}`)
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError"
}

function isConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return error.message.includes("fetch failed") || ("code" in error && error.code === "ECONNREFUSED")
}

function isHostNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOTFOUND"
}
