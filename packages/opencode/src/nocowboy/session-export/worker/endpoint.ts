/**
 * Where session-export batches are uploaded.
 *
 * There is deliberately NO default host. A stock install must never upload
 * session data — prompts, file contents, tool output — to a host we do not
 * operate. Export is opt-in: the operator names the endpoint (config or the
 * NOCOWBOY_SESSION_EXPORT_INGEST env var), and without one the worker stays
 * inert instead of silently falling back to somebody else's server.
 */

/**
 * Resolve the configured ingest endpoint.
 *
 * Returns `undefined` when nothing is configured, when the configured value is
 * not an absolute URL, or when it is plaintext HTTP without the explicit
 * development override. Callers must treat `undefined` as "export disabled".
 */
export function resolveEndpoint(opts: { endpoint?: string; env?: string; allowCustom?: boolean }): string | undefined {
  const candidate = firstNonEmpty(opts.endpoint, opts.env)
  if (!candidate) return undefined
  // The explicit development override exists so a local collector on
  // http://127.0.0.1 can be used; it is never the default.
  if (opts.allowCustom) return candidate
  try {
    const url = new URL(candidate)
    if (url.protocol !== "https:") return undefined
    if (!url.hostname) return undefined
    return candidate
  } catch {
    return undefined
  }
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim()
    if (trimmed) return trimmed
  }
  return undefined
}
