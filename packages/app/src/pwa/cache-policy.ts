/**
 * Cache policy for the installable PWA shell.
 *
 * The rule is an allowlist: only paths that belong to the application shell may
 * be precached or served from the cache. Every other same-origin request — every
 * API route and the `/event` SSE stream — goes straight to the network, because
 * a stale transcript on a phone is worse than a spinner.
 *
 * This module is the single source of truth for that policy. It is imported by
 * the service worker bundle, by `script/build-sw.ts` (which turns it into the
 * precache list) and by `test/pwa.test.ts`, so the shipped worker cannot drift
 * from the tested policy.
 */

export class PwaPolicyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "PwaPolicyError"
  }
}

/** Paths that make up the app shell. Anything outside this list is data. */
const SHELL_PATTERNS: readonly RegExp[] = [
  /^\/$/,
  /^\/index\.html$/,
  /^\/favicon\.svg$/,
  /^\/manifest\.webmanifest$/,
  /^\/icon-(?:\d+|\d+-maskable)\.png$/,
  /^\/assets\/[A-Za-z0-9._-]+\.(?:js|css)$/,
]

/** Shell files that exist in every build, independent of the hashed assets. */
export const SHELL_STATIC: readonly string[] = [
  "/",
  "/index.html",
  "/favicon.svg",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-192-maskable.png",
  "/icon-512-maskable.png",
]

/** The cached document used when a navigation cannot reach the server. */
export const SHELL_ENTRY = "/index.html"

export const CACHE_PREFIX = "nocowboy-shell-"

/** `true` when the pathname is part of the app shell and therefore cacheable. */
export function isShellPath(pathname: string): boolean {
  return SHELL_PATTERNS.some((pattern) => pattern.test(pathname))
}

/**
 * Rejects a precache list that contains anything data-bearing. A test passes
 * every API route (and `/event`) through this function; adding one to the list
 * in `buildShellPrecache` or in the worker would fail install *and* the suite.
 */
export function assertShellPrecache(paths: readonly string[]): void {
  for (const path of paths) {
    if (!path.startsWith("/") || path.startsWith("//")) {
      throw new PwaPolicyError(`precache entry must be a root-relative path: ${JSON.stringify(path)}`)
    }
    if (path.includes("?") || path.includes("#")) {
      throw new PwaPolicyError(`precache entry must not carry a query or fragment: ${JSON.stringify(path)}`)
    }
    if (!isShellPath(path)) {
      throw new PwaPolicyError(`refusing to precache non-shell path: ${JSON.stringify(path)}`)
    }
  }
}

/** Hashed JS/CSS references emitted by Vite into the built `index.html`. */
export function shellAssetsFromHtml(html: string): string[] {
  const assets: string[] = []
  for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const path = match[1]!
    if (!path.startsWith("/assets/")) continue
    if (!isShellPath(path)) continue
    if (!assets.includes(path)) assets.push(path)
  }
  return assets
}

/** Static shell files plus the hashed assets referenced by this build's HTML. */
export function buildShellPrecache(html: string): string[] {
  const entries: string[] = []
  for (const path of [...SHELL_STATIC, ...shellAssetsFromHtml(html)]) {
    if (!entries.includes(path)) entries.push(path)
  }
  assertShellPrecache(entries)
  return entries
}

export type RequestPlan = "network" | "cache" | "navigation"

/**
 * Decides what the fetch handler does with a request:
 * - `network`    — leave it alone (API, `/event`, POST, cross-origin, unknown)
 * - `navigation` — network first, cached shell as the offline fallback
 * - `cache`      — precached shell asset, cache first
 */
export function requestPlan(
  request: { readonly method: string; readonly url: string; readonly mode: string },
  precache: readonly string[],
  origin: string,
): RequestPlan {
  if (request.method.toUpperCase() !== "GET") return "network"

  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return "network"
  }

  if (url.origin !== origin) return "network"
  if (request.mode === "navigate") return "navigation"
  if (precache.includes(url.pathname) && isShellPath(url.pathname)) return "cache"
  return "network"
}
