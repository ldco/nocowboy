/**
 * Redirect guard for remote MCP transports.
 *
 * Why: a remote MCP server that answers with a redirect to another origin is a
 * token-interception vector. `fetch` follows redirects by default, and for
 * 301/302/303 in response to a POST it silently downgrades the request to GET,
 * so an `Authorization` header or OAuth payload can be replayed at a host the
 * user never configured. This guard makes every hop explicit:
 *
 * - redirects are only followed when the target is the same origin (see
 *   `isSameMcpOrigin` for the exact rule, including the http -> https upgrade);
 * - a cross-origin redirect is refused with `McpRedirectError` naming the final
 *   URL, before any request is sent to that URL;
 * - 301/302/303 in response to a POST never downgrade to GET. A same-origin
 *   redirect is re-issued as a POST (method and body preserved), and a body
 *   that cannot be replayed safely is refused instead;
 * - the guard is supplied as the transport's `fetch`, so it also covers the
 *   SSE probe (GET) and OAuth metadata/token requests.
 */

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const METHOD_DOWNGRADE_STATUSES = new Set([301, 302, 303])
const DEFAULT_PORT: Record<string, string> = { "http:": "80", "https:": "443" }
const DEFAULT_MAX_REDIRECTS = 10

/** Minimal fetch signature accepted by the MCP SDK (`FetchLike`). */
export type McpFetch = (url: string | URL, init?: RequestInit) => Promise<Response>

export type McpRedirectReason = "cross-origin" | "method-not-replayable" | "too-many-redirects"

export interface McpRedirectDetails {
  from: string
  to: string
  status?: number
}

/**
 * The exact same-origin rule for MCP redirects.
 *
 * 1. The hostname must match exactly (case-insensitive). Subdomains are
 *    different origins; there is no "same site" relaxation.
 * 2. The scheme must either be identical, or be an http -> https upgrade.
 *    https -> http (a downgrade) is always refused.
 * 3. Effective ports must match. Default ports are normalised: `:80` for http
 *    and `:443` for https. For the http -> https upgrade the default pair
 *    (80 -> 443) is allowed, as is an explicitly identical non-default port
 *    (e.g. http://host:8443 -> https://host:8443).
 *
 * Consequences: a path change on the same scheme/port is allowed; http -> https
 * on the same host is allowed; any host, port or downgrade change is refused.
 */
export function isSameMcpOrigin(from: URL, to: URL): boolean {
  if (from.hostname.toLowerCase() !== to.hostname.toLowerCase()) return false

  const fromPort = from.port === "" ? DEFAULT_PORT[from.protocol] : from.port
  const toPort = to.port === "" ? DEFAULT_PORT[to.protocol] : to.port
  if (fromPort === undefined || toPort === undefined) return false

  if (from.protocol === to.protocol) return fromPort === toPort
  if (from.protocol !== "http:" || to.protocol !== "https:") return false
  return fromPort === "80" ? toPort === "443" : fromPort === toPort
}

export class McpRedirectError extends Error {
  readonly reason: McpRedirectReason
  readonly from: string
  readonly to: string
  readonly status?: number

  constructor(reason: McpRedirectReason, details: McpRedirectDetails) {
    super(messageFor(reason, details))
    this.name = "McpRedirectError"
    this.reason = reason
    this.from = details.from
    this.to = details.to
    this.status = details.status
  }
}

function messageFor(reason: McpRedirectReason, details: McpRedirectDetails): string {
  switch (reason) {
    case "cross-origin":
      return (
        `MCP server connection refused: ${details.from} redirected to ${details.to}, which is a different origin. ` +
        `Cross-origin redirects are not followed because they can leak credentials or OAuth tokens. ` +
        `Update the MCP server URL in your config to ${details.to} explicitly if that host is intended.`
      )
    case "method-not-replayable":
      return (
        `MCP server connection refused: ${details.from} responded ${details.status ?? "with a redirect"} to a POST ` +
        `and redirected to ${details.to}, but the request body cannot be replayed safely. ` +
        `Update the MCP server URL in your config to ${details.to} explicitly if that host is intended.`
      )
    case "too-many-redirects":
      return (
        `MCP server connection refused: too many redirects while connecting to ${details.from}. ` +
        `The last redirect target was ${details.to}.`
      )
  }
}

function isReplayableBody(body: BodyInit | null | undefined): boolean {
  if (body === undefined || body === null) return true
  if (typeof body === "string") return true
  if (body instanceof URLSearchParams) return true
  if (body instanceof ArrayBuffer) return true
  if (ArrayBuffer.isView(body)) return true
  if (typeof Blob !== "undefined" && body instanceof Blob) return true
  if (typeof FormData !== "undefined" && body instanceof FormData) return true
  return false
}

/**
 * Wrap `baseFetch` so every remote MCP HTTP request uses `redirect: "manual"`
 * and every redirect hop is validated by `isSameMcpOrigin` before it is
 * followed.
 */
export function createMcpRedirectFetch(
  initialUrl: URL | string,
  baseFetch: McpFetch = fetch,
  maxRedirects: number = DEFAULT_MAX_REDIRECTS,
): McpFetch {
  const initial = new URL(initialUrl.toString())

  return async (input, init) => {
    let url = new URL(input.toString(), initial)
    const method = (init?.method ?? "GET").toUpperCase()
    const headers = init?.headers
    const body = init?.body
    const replayable = isReplayableBody(body)

    let nextInput: string | URL = url.toString()
    let nextInit: RequestInit = { ...(init ?? {}), redirect: "manual" }

    for (let redirects = 0; ; redirects++) {
      const response = await baseFetch(nextInput, nextInit)
      if (!REDIRECT_STATUSES.has(response.status)) return response

      const location = response.headers.get("location")
      if (!location) return response

      const target = new URL(location, url)

      if (!isSameMcpOrigin(url, target)) {
        await response.body?.cancel().catch(() => {})
        throw new McpRedirectError("cross-origin", { from: url.toString(), to: target.toString() })
      }

      if (method === "POST" && METHOD_DOWNGRADE_STATUSES.has(response.status) && !replayable) {
        await response.body?.cancel().catch(() => {})
        throw new McpRedirectError("method-not-replayable", {
          from: url.toString(),
          to: target.toString(),
          status: response.status,
        })
      }

      if (redirects >= maxRedirects) {
        await response.body?.cancel().catch(() => {})
        throw new McpRedirectError("too-many-redirects", { from: initial.toString(), to: target.toString() })
      }

      await response.body?.cancel().catch(() => {})

      // 301/302/303 normally switch POST to GET in fetch. MCP POST endpoints
      // are JSON-RPC: follow the redirect ourselves with the original method
      // and body instead of letting the body be dropped.
      url = target
      nextInput = target.toString()
      nextInit = {
        ...(init ?? {}),
        method,
        headers,
        body,
        redirect: "manual",
      }
    }
  }
}
