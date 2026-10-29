# Installable PWA shell

**Item:** `pwa-installable` (v1.7.0, P1)
**Status:** implemented

## What was wrong

`packages/app` was a real mobile control client after `web-control-client`, but it was not an
app. A phone could only reach it by keeping a browser tab open against a reachable server:

- No `manifest.webmanifest`, no icons and no `display: standalone`, so neither Android nor
  iOS offered "Add to Home Screen"; the launch was a browser tab with browser chrome.
- No service worker at all. Once the phone lost the tailnet / relay, the next reload was a
  browser error page — even though the shell (HTML + hashed JS/CSS) had not changed.
- The theme colour was not declared, so the standalone status bar was white while the app was
  dark.

Caching the client naively would have been worse than no cache: a cached `/session/{id}/message`
or a cached `/event` frame shows a transcript that is not the current turn. A stale transcript
is worse than a spinner.

## What changed

### Manifest, icons and document metadata

| File | Purpose |
|---|---|
| `packages/app/public/manifest.webmanifest` | `name`, `short_name`, `start_url: "/"`, `scope: "/"`, `display: "standalone"`, `theme_color`/`background_color`, 192 and 512 PNG icons with `sizes` and `type` |
| `packages/app/public/icon-192.png`, `icon-512.png` | Real opaque RGB PNGs rendered from the repo's `favicon.svg` brand mark on the brand orange (`#FF6800`), then flattened so iOS does not composite transparent corners onto black |
| `packages/app/index.html` | `rel="manifest"`, `theme-color` (kept in sync with the stored light/dark theme by the existing preload script), `apple-touch-icon`, `apple-mobile-web-app-*` and `mobile-web-app-capable` |

Icons are 15.6 kB and 48.8 kB; neither is a placeholder. The manifest is verified in the test
suite by parsing the PNG IHDR chunk, not just by byte length.

### The cache policy is an allowlist, and it is the single source of truth

`packages/app/src/pwa/cache-policy.ts` is plain TypeScript with no worker globals, imported by
the worker bundle, by the build script and by the test suite:

| Export | Contract |
|---|---|
| `isShellPath(pathname)` | `true` only for `/`, `/index.html`, `/favicon.svg`, `/manifest.webmanifest`, `/icon-*.png` and `/assets/<hashed>.{js,css}` — an allowlist, not a denylist |
| `assertShellPrecache(paths)` | Throws `PwaPolicyError` for any entry outside the shell, for external or protocol-relative URLs and for query/fragment-bearing entries |
| `shellAssetsFromHtml(html)` | Extracts the hashed `/assets/*` references Vite writes into the built `index.html` |
| `buildShellPrecache(html)` | Static shell files + this build's hashed assets, deduplicated and validated |
| `requestPlan(request, precache, origin)` | `network` for every non-GET, cross-origin, API or `/event` request; `navigation` for document loads; `cache` only for a precached shell path |

Because the rule is an allowlist, an API route cannot be "forgotten" in a denylist: adding
`/session/ses_1` or `/event` anywhere in the precache list is rejected before a worker is
written, and `requestPlan` still answers `network` for every route the instance API exposes.

### Thin worker, thin registration, generated precache list

| File | Purpose |
|---|---|
| `packages/app/public/sw.js` | The tracked worker source: imports `createWorker`, carries the two build placeholders and nothing else. It has no precache array and no route list to edit. |
| `packages/app/src/pwa/worker.ts` | `createWorker(scope, config)` — install precaches with `cache: "reload"`, `skipWaiting`, activate prunes older `nocowboy-shell-*` caches and claims clients, fetch answers only `cache`/`navigation` plans. Only `install` ever writes to the cache; navigations are network-first so a deploy is visible on the next launch and the cached document is only the offline fallback. Takes the scope as a parameter, so the whole handler is driven in tests with a fake `CacheStorage`. |
| `packages/app/script/build-sw.ts` | Runs after Vite: reads `dist/index.html`, builds the precache list, hashes it into a cache version, bundles `public/sw.js` with Bun into a self-contained IIFE and injects `__SW_VERSION__` / `__SW_PRECACHE__`. It fails the build if an entry is missing from `dist` or a placeholder survives. |
| `packages/app/src/pwa/register.ts` | `shouldRegisterPwa` / `registerPwa` — production only, `http(s)` only, skipped when `navigator.serviceWorker` is missing, never throws into startup |
| `packages/app/src/main.tsx` | Registers on `load` behind `import.meta.env.PROD` |
| `packages/opencode/src/server/shared/ui.ts` | Serves `/sw.js` with `cache-control: no-cache` so the browser revalidates the worker instead of heuristically reusing an older build |

The precache list has to be generated: the JS/CSS names are content-hashed by Vite, so no
hand-written list can be correct. The build derives it from the built document through the same
validator the tests use, and `public/sw.js` exists only as a binding — there is nowhere left to
paste an API route.

### Building and embedding

`bun run build` in `packages/app` is `vite build && bun run script/build-sw.ts`. Vite copies
`public/` into `dist/` and emits the hashed bundle; the script then overwrites `dist/sw.js` with
the bundled worker. `packages/opencode/script/web-ui.ts` embeds `dist/**` unchanged, so the
manifest, both icons and the worker ship inside the binary and are served by `serveUIEffect`.

## Verification

### Policy, worker and manifest

```
$ cd packages/app && bun test test/pwa.test.ts
bun test v1.3.14 (0d9b296a)

 22 pass
 0 fail
 245 expect() calls
Ran 22 tests across 1 file. [18.00ms]
```

What the suite proves:

1. **Manifest** — name/short_name/start_url/scope/standalone/theme colour present; 192 and 512
   PNG icons declared with matching `sizes` and `type`; every icon parses as a PNG whose IHDR
   width and height equal the declared size, and is opaque RGB (not an empty placeholder).
2. **Precache list** — `buildShellPrecache` returns the static shell plus the hashed bundle
   assets only; adding any of 22 real API routes (`/event`, `/session/...`, `/permission/...`,
   `/question/...`, `/project`, `/config`, `/global/health`, `/pty/...`, …) throws
   `PwaPolicyError`, as do external URLs and query-bearing entries. This is the test that fails
   if an API route is ever added to the precache list.
3. **Request planning** — API/SSE/POST/cross-origin/unknown requests → `network`; navigations →
   `navigation`; precached shell assets → `cache`.
4. **Worker install** — caches exactly the shell list against the versioned cache name, with
   `cache: "reload"`, and fails rather than silently caching a broken shell when an asset 404s.
5. **Worker activate** — deletes `nocowboy-shell-*` caches from older builds, keeps unrelated
   caches, claims clients.
6. **Worker fetch** — no `respondWith` for any API route or `/event` (and nothing written to
   the cache); a precached asset is served without a network hit; an offline navigation falls
   back to the cached `/index.html`; an online navigation uses the network and caches nothing.
7. **Registration** — no dev registration, no registration without the service worker API, no
   registration on `file:`, `register("/sw.js", { scope: "/" })` in production, and a rejecting
   container returns `undefined` instead of breaking startup.

### Quality gates

```
$ cd packages/app && bun run typecheck
$ tsgo --noEmit
(no diagnostics)

$ cd packages/app && bun run build
dist/index.html                  2.02 kB │ gzip:  0.91 kB
dist/assets/index--8aSJdaT.css  11.47 kB │ gzip:  2.94 kB
dist/assets/index-D-zTGHY3.js   57.33 kB │ gzip: 19.98 kB
Wrote dist/sw.js (version 4af641d006dc, 8 precached entries, 2959 bytes)
  precache /
  precache /index.html
  precache /favicon.svg
  precache /manifest.webmanifest
  precache /icon-192.png
  precache /icon-512.png
  precache /assets/index-D-zTGHY3.js
  precache /assets/index--8aSJdaT.css
```

`dist/` contains `index.html`, `assets/`, `favicon.svg`, `manifest.webmanifest`, `icon-192.png`,
`icon-512.png` and `sw.js`; the worker inlines the policy and the generated list.

### Embedded in the binary

```
$ cd packages/opencode && bun test test/nocowboy/web-ui-embed.test.ts
 7 pass
 0 fail
 62 expect() calls
Ran 7 tests across 1 file. [4.54s]
```

The new case requests `/manifest.webmanifest`, `/sw.js` and both icons through the production
`serveUIEffect` path and compares the served bytes with `dist/`, asserts
`application/manifest+json` / `text/javascript` / `image/png`, asserts `cache-control: no-cache`
on the worker, and asserts that `/sw.js` served to a client sending `Accept: text/html` is
still the worker (not the SPA shell) with no build placeholders left.

## Acceptance criteria verdict

| # | Requirement | Verdict | Evidence |
|---|---|---|---|
| 1 | Manifest declares name, short_name, start_url, display standalone, theme_color and 192/512 icons | **PASS** | `pwa.test.ts` → "web app manifest" (fields, icon `sizes`/`type`, PNG IHDR dimensions) |
| 2 | Service worker precaches only the app shell; API and `/event` are never served from cache | **PASS** | `pwa.test.ts` → "shell cache policy" (allowlist + 22 API routes rejected) and "service worker" (no interception, no cache writes for API/SSE; offline navigation serves `/index.html`) |
| 3 | Installed app launches standalone and survives one reload offline with the shell only | **PARTIAL — manual not performed** | Launch path is now possible (manifest + standalone + registered worker) and the offline reload is covered in the worker test with a fake `CacheStorage`; no physical Android/iOS install was done in this environment |
| 4 | Safe-area insets respected | **PARTIAL — manual not performed** | `viewport-fit=cover` is in `index.html` and `src/index.css` keeps `env(safe-area-inset-*)` on the shell from `web-control-client`; no device check was done here |

## Residual risk

- **Maskable icons are declared separately.** `icon-192-maskable.png` and
  `icon-512-maskable.png` carry the mark at 70% on the brand background, so the artwork stays
  inside the maskable safe zone (verified by decoding the PNG in the test and asserting the
  non-background bounding box). The plain `any` pair is untouched, so a launcher that ignores
  `purpose` still gets the original artwork.
- **Update latency.** The embedded server now sends `cache-control: no-cache` for `/sw.js`, but
  browsers may still reuse a worker script for up to their 24-hour cap. The next launch after
  that picks up the new shell; the cache name is versioned from the built document, so an old
  shell is never mixed with new hashed assets.
- **No queue/background sync.** Offline is read-shell-only by design: API calls simply fail and
  the control plane shows its existing offline state. Nothing is replayed later.
- **Manual device checks outstanding** for AC 3 and AC 4 (see table above).

## Post-1.7.2 fixes

### A password-protected server returned 401 for the manifest and icons

`server/shared/public-ui.ts` kept the upstream asset names (`/site.webmanifest`,
`/web-app-manifest-192x192.png`, `/web-app-manifest-512x512.png`) while the mobile
shell ships `/manifest.webmanifest`, `/sw.js`, `/favicon.svg` and `/icon-*.png`.
Those stale entries were dead at the root path, so the real shell assets went
through basic auth — and a browser fetches the manifest **without** credentials
even on the same origin (it needs `crossorigin="use-credentials"` otherwise), so
the install prompt never appeared on a password-protected server, which is the
only supported phone deployment.

| Before | After |
|---|---|
| `GET /manifest.webmanifest` → `401`, `/sw.js` → `401`, `/icon-192.png` → `401` | `200` `application/manifest+json`, `200` `text/javascript`, `200` `image/png` |
| `GET /site.webmanifest` → `404` (public, but nothing there) | removed |
| `/` and `/session*` → `401` | unchanged (`401`) |

The allowlist is still read-only (`GET` only) and still contains shell files
only — no session data. Two tests guard it:

- `test/server/httpapi-ui.test.ts` → "serves the PWA shell assets without auth
  even when a server password is set" (fails on the pre-fix code) and asserts
  `/` still requires auth.
- `test/nocowboy/web-ui-embed.test.ts` → "keeps the auth-bypassing allowlist in
  sync with the shipped PWA assets" derives the icon list from the built
  `manifest.webmanifest`, so renaming an icon without updating the server fails
  the suite instead of silently 401-ing the browser.

### Installation is impossible over plain-HTTP LAN, and the guide said otherwise

A service worker and the install prompt require a **secure context**: `https://`
or `localhost`. `http://192.168.1.5:4096` is neither, so the phone gets a
bookmark-style shortcut on Android (with browser chrome), no offline shell, and
no Web Push. Only the tailnet (or another TLS endpoint) yields a real installed
app. `docs/guides/mobile-1.7.0.md` now says this explicitly instead of listing
"Install app" right after the LAN instructions.
