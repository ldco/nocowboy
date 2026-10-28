/**
 * Resolves the NoCowboy relay gateway.
 *
 * The relay gateway is the NoCowboy-owned service that terminates the remote
 * control WebSocket (`/api/user/cli`) and the session share/ingest HTTP API
 * (`/api/session`). It is intentionally configurable so self-hosted deployments
 * and tests can point at their own instance.
 *
 * Resolution order (first defined value wins):
 *   1. `NOCOWBOY_GATEWAY_URL` environment variable
 *   2. `NOCOWBOY_SESSION_INGEST_URL` legacy environment variable
 *   3. `gateway_url` in nocowboy.json / nocowboy.jsonc / global config
 *   4. {@link DEFAULT_URL}
 *
 * An explicitly empty or malformed value is a configuration error and fails
 * with an actionable message instead of producing a dead socket.
 */
export namespace Gateway {
  /** Canonical NoCowboy relay gateway. Never point this at a Kilo host. */
  export const DEFAULT_URL = "https://relay.nocowboy.dev"

  /** Config key in nocowboy.json (also accepted as `gateway_url` in global config). */
  export const CONFIG_KEY = "gateway_url"

  /** Primary env override. */
  export const ENV_KEY = "NOCOWBOY_GATEWAY_URL"

  /** Backwards-compatible env override inherited from the session ingest code. */
  export const LEGACY_ENV_KEY = "NOCOWBOY_SESSION_INGEST_URL"

  export type Source = "env" | "legacy-env" | "config" | "default"

  export type Resolved = {
    url: string
    source: Source
  }

  export type StatusView = {
    url?: string
    source?: Source
    enabled: boolean
    connected: boolean
    lastError?: string
  }

  export class ConfigError extends Error {
    readonly setting: string
    readonly value: string | undefined

    constructor(input: { setting: string; value: string | undefined; reason: string }) {
      super(
        `Relay gateway is not configured: ${input.reason}. ` +
          `Set "${CONFIG_KEY}" in nocowboy.json or the ${ENV_KEY} environment variable ` +
          `(legacy: ${LEGACY_ENV_KEY}). Default gateway: ${DEFAULT_URL}.`,
      )
      this.name = "GatewayConfigError"
      this.setting = input.setting
      this.value = input.value
    }
  }

  export type ResolveInput = {
    env?: Record<string, string | undefined>
    config?: string | null
  }

  /** Validate and normalize a configured gateway URL. */
  export function normalize(raw: string, setting: string): string {
    const value = raw.trim().replace(/\/+$/, "")
    if (!value) {
      throw new ConfigError({ setting, value: raw, reason: `"${setting}" is empty` })
    }

    let parsed: URL
    try {
      parsed = new URL(value)
    } catch {
      throw new ConfigError({
        setting,
        value: raw,
        reason: `"${setting}" value "${raw}" is not a valid absolute URL`,
      })
    }

    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new ConfigError({
        setting,
        value: raw,
        reason: `"${setting}" value "${raw}" must use http:// or https://`,
      })
    }

    if (!parsed.hostname) {
      throw new ConfigError({
        setting,
        value: raw,
        reason: `"${setting}" value "${raw}" has no hostname`,
      })
    }

    if (parsed.search || parsed.hash) {
      throw new ConfigError({
        setting,
        value: raw,
        reason: `"${setting}" value "${raw}" must not include a query string or fragment`,
      })
    }

    return value
  }

  export function resolve(input: ResolveInput = {}): Resolved {
    const env = input.env ?? {}

    const primary = env[ENV_KEY]
    if (primary !== undefined) return { url: normalize(primary, ENV_KEY), source: "env" }

    const legacy = env[LEGACY_ENV_KEY]
    if (legacy !== undefined) return { url: normalize(legacy, LEGACY_ENV_KEY), source: "legacy-env" }

    if (input.config !== undefined && input.config !== null) {
      return { url: normalize(input.config, CONFIG_KEY), source: "config" }
    }

    return { url: DEFAULT_URL, source: "default" }
  }

  export type EnableFailure = {
    /** HTTP status the server should return for an enable failure. */
    status: 400 | 401 | 500
    message: string
  }

  /**
   * Classify an enable failure so the HTTP surface never collapses every cause
   * into a bare 401. Configuration problems are retryable 400s, missing
   * credentials are 401s with instructions, everything else is a 500 with the
   * real reason.
   */
  export function classifyEnableFailure(error: unknown): EnableFailure {
    const message = (error instanceof Error ? error.message || error.name : String(error)).trim()
    const text = message || "Unable to enable remote: unknown failure"
    if (error instanceof ConfigError) return { status: 400, message: text }
    if (/credentials|auth login|verify NoCowboy credentials/i.test(text)) return { status: 401, message: text }
    return { status: 500, message: text }
  }

  /** Convert the HTTP(S) gateway base into a WebSocket origin. */
  export function toWebSocket(url: string): string {
    return url.replace(/^https:\/\//, "wss://").replace(/^http:\/\//, "ws://")
  }

  function sourceLabel(source: Source | undefined): string {
    switch (source) {
      case "env":
        return "env"
      case "legacy-env":
        return "env (legacy)"
      case "config":
        return "config"
      case "default":
        return "default"
      default:
        return "unknown"
    }
  }

  /** Render the human-readable report used by `nocowboy remote --status`. */
  export function formatStatus(view: StatusView): string {
    const gateway = view.url
      ? `Relay gateway: ${view.url} (${sourceLabel(view.source)})`
      : `Relay gateway: not configured (set "${CONFIG_KEY}" or ${ENV_KEY})`
    const state = view.enabled
      ? `Remote connection: enabled (${view.connected ? "connected" : "disconnected"})`
      : "Remote connection: disabled"
    const error = view.lastError ? `Last error: ${view.lastError}` : "Last error: none"
    return [gateway, state, error].join("\n")
  }
}
