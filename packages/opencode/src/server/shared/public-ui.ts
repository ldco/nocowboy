// Static UI assets the browser fetches outside page-auth control, e.g. the
// `<link rel="manifest">` request, the service worker script and the launcher
// icons. They bypass auth so a password-protected server can still install and
// update the PWA; they carry no session data.
//
// The names must match what `packages/app/dist` actually ships — a stale entry
// is invisible to the server (it just 404s after passing the allowlist), so keep
// them in sync with `packages/app/public`.
export const PUBLIC_UI_PATHS = new Set<string>([
  "/manifest.webmanifest",
  "/sw.js",
  "/favicon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-192-maskable.png",
  "/icon-512-maskable.png",
])

export function isPublicUIPath(method: string, pathname: string) {
  return method === "GET" && PUBLIC_UI_PATHS.has(pathname)
}
