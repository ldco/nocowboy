import { NOCOWBOY_API_BASE, NOCOWBOY_OPENROUTER_BASE } from "./constants"
import { getNoCowboyUrlFromToken } from "../auth/token"

const GATEWAY_PATH = "/api/gateway/"
const OPENROUTER_PATH = "/api/openrouter/"

function resolveRouteBase(url: string, targetPath: string): string {
  const parsed = new URL(url)
  const apiIndex = parsed.pathname.indexOf("/api/")
  if (apiIndex >= 0) {
    parsed.pathname = parsed.pathname.substring(0, apiIndex) + targetPath
  } else {
    parsed.pathname = targetPath
  }
  parsed.search = ""
  parsed.hash = ""
  return parsed.toString()
}

/**
 * Base URL for gateway requests.
 *
 * There is no shipped default host: a missing base is an explicit, actionable
 * error. Silently falling back to a vendor host would send the user's API key
 * and prompts to a service this project does not operate.
 */
function requireBase(opts?: { baseURL?: string }): string {
  const base = opts?.baseURL?.trim() || NOCOWBOY_API_BASE.trim()
  if (!base) {
    throw new Error(
      "NoCowboy gateway base URL is not configured: set NOCOWBOY_API_URL, pass baseURL, or use a token that carries the gateway URL. No default host is shipped.",
    )
  }
  return base
}

/**
 * Configured API root, without any gateway route appended.
 *
 * Callers that build their own path (for example the embedding catalog
 * endpoint) need this base: passing the already-routed
 * `resolveNoCowboyGatewayBaseUrl()` result would duplicate `/api/gateway/`.
 */
export function resolveNoCowboyApiBaseUrl(opts?: { baseURL?: string }): string {
  return requireBase(opts)
}

export function resolveNoCowboyGatewayBaseUrl(opts?: { baseURL?: string; token?: string }): string {
  if (opts?.token) {
    const tokenUrl = getNoCowboyUrlFromToken(opts.token)
    if (tokenUrl) return resolveRouteBase(tokenUrl, GATEWAY_PATH)
  }
  return resolveRouteBase(requireBase(opts), GATEWAY_PATH)
}

export function resolveNoCowboyOpenRouterBaseUrl(opts?: { baseURL?: string; token?: string }): string {
  if (opts?.token) {
    const tokenUrl = getNoCowboyUrlFromToken(opts.token)
    if (tokenUrl) return resolveRouteBase(tokenUrl, OPENROUTER_PATH)
  }
  return resolveRouteBase(requireBase(opts), OPENROUTER_PATH)
}
