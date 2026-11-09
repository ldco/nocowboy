import { DEFAULT_CONFIG } from "./defaults.mjs"

// Accept the legacy snake_case key for one release, then normalize it.
function normalize(input) {
  if (!input || !Object.hasOwn(input, "timeout_ms")) return input ?? {}
  const { timeout_ms, ...rest } = input
  return { ...rest, timeoutMs: timeout_ms }
}

// Build the server configuration from defaults and caller overrides.
export function serverConfig(input = {}) {
  const merged = { ...DEFAULT_CONFIG, ...normalize(input) }
  return {
    timeoutMs: merged.timeoutMs,
    retries: merged.retries,
  }
}
