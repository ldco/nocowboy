/**
 * NoCowboy gateway configuration constants.
 *
 * There is deliberately NO default host here. This package is a stub inherited
 * from the upstream fork, and a shipped default pointed every install at the
 * vendor's API (including data handled with the user's key). The base URL now
 * comes only from configuration or the environment; a missing base is an
 * explicit error, never a silent request to somebody else's server.
 */

/** Environment variable for the NoCowboy API base URL */
export const ENV_NOCOWBOY_API_URL = "NOCOWBOY_API_URL"

/** No default: a base URL must be configured explicitly. */
export const DEFAULT_NOCOWBOY_API_URL = ""

/** Environment variable for a custom chat URL */
export const NOCOWBOY_CHAT_URL_ENV = "NOCOWBOY_CHAT_URL"

/** No default chat host. */
export const NOCOWBOY_DEFAULT_CHAT_URL = ""

/** Environment variable for a custom event-service URL */
export const NOCOWBOY_EVENT_SERVICE_URL_ENV = "EVENT_SERVICE_URL"

/** No default event-service host. */
export const NOCOWBOY_DEFAULT_EVENT_SERVICE_URL = ""

type Env = Record<string, string | undefined>

function envValue(env: Env, key: string, fallback: string): string {
  return env[key]?.trim() || fallback
}

/**
 * Resolve the API base from an environment map.
 *
 * Pure on purpose: the exported constant is computed once at import time, so
 * the only way to test the environment behaviour is to call this with an
 * explicit map instead of mutating `process.env` after the module loaded.
 */
export function resolveApiBase(env: Env = process.env): string {
  return envValue(env, ENV_NOCOWBOY_API_URL, DEFAULT_NOCOWBOY_API_URL)
}

/** Resolve the chat base from an environment map (no default host). */
export function resolveChatUrl(env: Env = process.env): string {
  return envValue(env, NOCOWBOY_CHAT_URL_ENV, NOCOWBOY_DEFAULT_CHAT_URL)
}

/** Resolve the event-service URL from an environment map (no default host). */
export function resolveEventServiceUrl(env: Env = process.env): string {
  return envValue(env, NOCOWBOY_EVENT_SERVICE_URL_ENV, NOCOWBOY_DEFAULT_EVENT_SERVICE_URL)
}

/**
 * OpenRouter-compatible base derived from the API base, with the trailing
 * slash collapsed so `${base}api/openrouter` never doubles it.
 */
export function resolveOpenRouterBase(apiBase: string): string {
  const base = apiBase.trim().replace(/\/+$/, "")
  return base ? `${base}/api/openrouter` : ""
}

/** Base URL for the NoCowboy API — set NOCOWBOY_API_URL to use it. */
export const NOCOWBOY_API_BASE: string = resolveApiBase()

/** Chat base URL — set NOCOWBOY_CHAT_URL to use it. */
export const NOCOWBOY_CHAT_URL: string = resolveChatUrl()

/** Event-service URL — set EVENT_SERVICE_URL to use it. */
export const NOCOWBOY_EVENT_SERVICE_URL: string = resolveEventServiceUrl()

/** OpenRouter-compatible base, derived from the configured API base. */
export const NOCOWBOY_OPENROUTER_BASE: string = resolveOpenRouterBase(NOCOWBOY_API_BASE)

/** Device auth polling interval in milliseconds */
export const NOCOWBOY_POLL_INTERVAL_MS = 3000

/** Default model for authenticated users */
export const NOCOWBOY_DEFAULT_MODEL = "nocowboy-auto/free"

/** Default model for anonymous/free usage */
export const NOCOWBOY_DEFAULT_FREE_MODEL = "nocowboy-auto/free"

/** Token expiration duration in milliseconds (1 year) */
export const NOCOWBOY_TOKEN_EXPIRATION_MS = 365 * 24 * 60 * 60 * 1000

/** User-Agent header base value for requests */
export const NOCOWBOY_USER_AGENT_BASE = "nocowboy-provider"

/** Content-Type header value for requests */
export const NOCOWBOY_CONTENT_TYPE = "application/json"

/** Default provider name */
export const NOCOWBOY_DEFAULT_PROVIDER_NAME = "nocowboy"

/** Default API key for anonymous requests */
export const NOCOWBOY_ANONYMOUS_API_KEY = "anonymous"

/** Fetch timeout for model requests in milliseconds (10 seconds) */
export const NOCOWBOY_MODELS_FETCH_TIMEOUT_MS = 10 * 1000

/**
 * Header constants for NoCowboy API requests
 */
export const HEADER_NOCOWBOY_ORGANIZATIONID = "X-NOCOWBOY-ORGANIZATIONID"
export const HEADER_TASKID = "X-NOCOWBOY-TASKID"
export const HEADER_PARENT_TASKID = "X-NOCOWBOY-PARENT-TASKID"
export const HEADER_PROJECTID = "X-NOCOWBOY-PROJECTID"
export const HEADER_TESTER = "X-NOCOWBOY-TESTER"
export const HEADER_EDITORNAME = "X-NOCOWBOY-EDITORNAME"
export const HEADER_MACHINEID = "X-NOCOWBOY-MACHINEID"

/** Default editor name value */
export const NOCOWBOY_DEFAULT_EDITOR_NAME = "NoCowboy CLI"

/** Environment variable name for custom editor name */
export const ENV_EDITOR_NAME = "NOCOWBOY_EDITOR_NAME"

/** Environment variable name for version (set by CLI at startup) */
export const ENV_VERSION = "NOCOWBOY_VERSION"

/** Tester header value for suppressing warnings */
export const TESTER_SUPPRESS_VALUE = "SUPPRESS"

/** Header name for feature tracking */
export const HEADER_FEATURE = "X-NOCOWBOY-FEATURE"

/** Environment variable name for feature override */
export const ENV_FEATURE = "NOCOWBOY_FEATURE"

export const PROMPTS = [
  "codex",
  "gemini",
  "beast",
  "anthropic",
  "trinity",
  "anthropic_without_todo",
  "ling",
  "gpt55",
] as const

export const AI_SDK_PROVIDERS = [
  "alibaba",
  "anthropic",
  "mistral",
  "openai",
  "openai-compatible",
  "openrouter",
] as const

/** Literal union of the AI-SDK provider names the config schema accepts. */
export type AISdkProvider = (typeof AI_SDK_PROVIDERS)[number]

/** Literal union of the prompt names the config schema accepts. */
export type PromptName = (typeof PROMPTS)[number]
