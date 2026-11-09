import { DEFAULT_CONFIG } from "./defaults.mjs"

// Build the server configuration from defaults and caller overrides.
export function serverConfig(input = {}) {
  const merged = { ...DEFAULT_CONFIG, ...input }
  return {
    timeout_ms: merged.timeout_ms,
    retries: merged.retries,
  }
}
