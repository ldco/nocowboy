import { Log } from "../../util/log"

const log = Log.create({ service: "indexing-validation" })

/**
 * Sanitizes error messages by removing sensitive information like file paths and URLs
 * @param errorMessage The error message to sanitize
 * @returns The sanitized error message
 */
export function sanitizeErrorMessage(errorMessage: string): string {
  if (!errorMessage || typeof errorMessage !== "string") {
    return String(errorMessage)
  }

  let sanitized = errorMessage

  // Replace URLs first (http, https, ftp, file protocols)
  // This needs to be done before file paths to avoid partial replacements
  sanitized = sanitized.replace(
    /(?:https?|ftp|file):\/\/(?:localhost|[\w\-\.]+)(?::\d+)?(?:\/[\w\-\.\/\?\&\=\#]*)?/gi,
    "[REDACTED_URL]",
  )

  // Replace email addresses
  sanitized = sanitized.replace(/[\w\-\.]+@[\w\-\.]+\.\w+/g, "[REDACTED_EMAIL]")

  // Replace IP addresses (IPv4)
  sanitized = sanitized.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[REDACTED_IP]")

  // Replace file paths in quotes (handles paths with spaces)
  sanitized = sanitized.replace(/"[^"]*(?:\/|\\)[^"]*"/g, '"[REDACTED_PATH]"')

  // Replace file paths (Unix and Windows style)
  // Matches paths like /Users/username/path, C:\Users\path, ./relative/path, ../relative/path
  sanitized = sanitized.replace(
    /(?:\/[\w\-\.]+)+(?:\/[\w\-\.\s]*)*|(?:[A-Za-z]:\\[\w\-\.\\]+)|(?:\.{1,2}\/[\w\-\.\/]+)/g,
    "[REDACTED_PATH]",
  )

  // Replace port numbers that appear after colons (e.g., :11434, :8080)
  // Do this after URLs to avoid double replacement
  sanitized = sanitized.replace(/(?<!REDACTED_URL\]):(\d{2,5})\b/g, ":[REDACTED_PORT]")

  return sanitized
}

/**
 * HTTP error interface for embedder errors
 */
export interface HttpError extends Error {
  status?: number
  response?: {
    status?: number
  }
}

/**
 * Common error types that can occur during embedder validation
 */
export interface ValidationError {
  status?: number
  message?: string
  name?: string
  code?: string
}

/**
 * Maps HTTP status codes to appropriate error messages
 */
export function getErrorMessageForStatus(status: number | undefined, embedderType: string): string | undefined {
  switch (status) {
    case 401:
    case 403:
      return "Authentication failed. Please check your API key."
    case 404:
      return embedderType === "openai"
        ? "The specified embedding model is not available."
        : "Invalid endpoint URL. Please verify the endpoint."
    case 429:
      return "Service is temporarily unavailable due to rate limiting. Please try again later."
    case 402:
      return "Add credits to continue, or switch to a free embedding model."
    default:
      if (status && status >= 500 && status < 600) {
        return SERVICE_UNAVAILABLE_MESSAGE
      }
      if (status && status >= 400 && status < 600) {
        return "Configuration error. Please verify your embedder settings."
      }
      return undefined
  }
}

/**
 * Extracts status code from various error formats
 */
export function extractStatusCode(error: any): number | undefined {
  // Direct status property
  if (error?.status) return error.status

  // Response status property
  if (error?.response?.status) return error.response.status

  // Extract from error message (e.g., "HTTP 404: Not Found")
  if (error?.message) {
    const match = error.message.match(/HTTP (\d+):/)
    if (match) {
      return parseInt(match[1], 10)
    }
  }

  return undefined
}

/**
 * Extracts error message from various error formats
 */
export function extractErrorMessage(error: any): string {
  if (error?.message) {
    return error.message
  }

  if (typeof error === "string") {
    return error
  }

  if (error && typeof error === "object" && "toString" in error) {
    try {
      return String(error)
    } catch {
      return "Unknown error"
    }
  }

  return "Unknown error"
}

/**
 * User-facing message for a network/connectivity failure. The wording is
 * centralized so the host can recognize a *transient* failure without
 * duplicating the string: a single slow or briefly unreachable endpoint must
 * never be mistaken for a permanently broken configuration.
 */
export const CONNECTION_FAILED_MESSAGE = "Connection failed. Please check the endpoint URL and network connectivity."

/** 5xx / rate-limit responses are the service's problem, not the user's config. */
export const SERVICE_UNAVAILABLE_MESSAGE = "The embedding service is temporarily unavailable. Please try again later."

const NETWORK_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
])

const NETWORK_ERROR_MESSAGES = [
  // The OpenAI SDK reports an unreachable host as `APIConnectionError`
  // ("Connection error.") and a hung request as `APIConnectionTimeoutError`
  // ("Request timed out."). Neither carries a status code, so both used to fall
  // through as generic configuration errors.
  "connection error",
  "connection failed",
  "connection refused",
  "connection reset",
  "econnrefused",
  "econnreset",
  "enotfound",
  "etimedout",
  "eai_again",
  "enetunreach",
  "ehostunreach",
  "epipe",
  "request timed out",
  "timed out",
  "timeout",
  "fetch failed",
  "socket hang up",
  "network error",
  "no response",
  "http 0:",
]

function errorCode(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined
  const code = (value as Record<string, unknown>).code
  if (typeof code !== "string") return undefined
  const trimmed = code.trim()
  return trimmed || undefined
}

/**
 * True when the error is a network/connectivity/timeout failure or a 5xx/429
 * response — i.e. something that can succeed on a later attempt without the
 * user changing configuration.
 */
export function isTransientConnectionError(error: unknown): boolean {
  if (!error) return false

  const status = extractStatusCode(error)
  if (status !== undefined) return status === 429 || status >= 500

  const cause = (error as { cause?: unknown }).cause
  const codes = [errorCode(error), errorCode(cause)].filter((code): code is string => !!code)
  if (codes.some((code) => NETWORK_ERROR_CODES.has(code))) return true

  const message = extractErrorMessage(error).toLowerCase()
  if (!message) return false
  if (message.includes("aborterror")) return true
  return NETWORK_ERROR_MESSAGES.some((marker) => message.includes(marker))
}

/**
 * Classifies a validation error *message* (the only thing that survives the
 * embedder wrappers) as a transient connectivity/service failure.
 */
export function isTransientValidationError(message: string | undefined): boolean {
  if (!message) return false
  if (message === CONNECTION_FAILED_MESSAGE || message === SERVICE_UNAVAILABLE_MESSAGE) return true
  if (/temporarily unavailable|connection to embedding service failed/i.test(message)) return true
  return isTransientConnectionError(new Error(message))
}

/**
 * Standard validation error handler for embedder configuration validation
 * Returns a consistent error response based on the error type
 */
export function handleValidationError(
  error: any,
  embedderType: string,
  customHandlers?: {
    beforeStandardHandling?: (error: any) => { valid: boolean; error: string; transient?: boolean } | undefined
  },
): { valid: boolean; error: string; transient?: boolean } {
  // Allow custom handling first
  if (customHandlers?.beforeStandardHandling) {
    const customResult = customHandlers.beforeStandardHandling(error)
    if (customResult) return customResult
  }

  const statusCode = extractStatusCode(error)
  const errorMessage = extractErrorMessage(error)

  // Check for status-based errors first
  const statusError = getErrorMessageForStatus(statusCode, embedderType)
  if (statusError) {
    return {
      valid: false,
      error: statusError,
      transient: statusCode === 429 || (statusCode !== undefined && statusCode >= 500),
    }
  }

  // Check for connection errors
  if (isTransientConnectionError(error)) {
    return { valid: false, error: CONNECTION_FAILED_MESSAGE, transient: true }
  }
  if (errorMessage.includes("Failed to parse response JSON")) {
    return { valid: false, error: "Received an invalid response from the embedding service." }
  }

  // For generic errors, preserve the original error message if it's not a standard one
  if (errorMessage && errorMessage !== "Unknown error") {
    return { valid: false, error: errorMessage }
  }

  // Fallback to generic error
  return { valid: false, error: "Configuration error. Please verify your embedder settings." }
}

/**
 * Wraps an async validation function with standard error handling
 */
export async function withValidationErrorHandling<T extends { valid: boolean; error?: string }>(
  validationFn: () => Promise<T>,
  embedderType: string,
  customHandlers?: Parameters<typeof handleValidationError>[2],
): Promise<{ valid: boolean; error?: string; transient?: boolean }> {
  try {
    return await validationFn()
  } catch (error) {
    return handleValidationError(error, embedderType, customHandlers)
  }
}

/**
 * Formats an embedding error message based on the error type and context
 */
export function formatEmbeddingError(error: any, maxRetries: number): Error {
  const errorMessage = extractErrorMessage(error)
  const statusCode = extractStatusCode(error)

  if (statusCode === 401) {
    return new Error("Authentication failed. Please check your API key.")
  }
  if (statusCode) {
    return new Error(`Embedding request failed after ${maxRetries} attempts with status ${statusCode}: ${errorMessage}`)
  }
  return new Error(`Embedding request failed after ${maxRetries} attempts: ${errorMessage}`)
}
