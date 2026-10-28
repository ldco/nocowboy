---
feature_id: "pwa-installable"
status: "spec"
---

# Spec: Installable PWA shell for the mobile client

## Feature
- **ID:** `pwa-installable`
- **Description:** Manifest with standalone display, 192/512 icons, theme colour; a service worker that precaches only the application shell; session data is never cached — API and `/event` requests bypass the cache.
- **Acceptance criteria:** `docs/roadmap.json` → `acceptance_criteria`

## Technical context
`packages/app` is a SolidJS SPA embedded in the binary (`web-control-client` gave it real screens). There is no manifest and no service worker anywhere in the repo. A stale transcript on a phone is worse than a spinner, so the cache policy is shell-only.

## Files to change

| File | Change |
|------|--------|
| `packages/app/public/manifest.webmanifest` | name, short_name, start_url, display standalone, theme_color, 192/512 icons |
| `packages/app/public/icon-192.png`, `icon-512.png` | icons |
| `packages/app/public/sw.js` | precache the shell; network-only for `/session`, `/project`, `/permission`, `/question`, `/event`, and anything not a shell asset |
| `packages/app/index.html` | manifest link, theme-color meta, apple-touch icon |
| `packages/app/src/main.tsx` | register `/sw.js` in production only |
| `packages/app/test/pwa.test.ts` | manifest fields, cache policy, no session data in the cache list |

## Implementation steps

1. Shell precache list is exactly the built index + hashed JS/CSS + icons/manifest — nothing data-bearing.
2. The fetch handler answers navigation requests from the cached shell, passes `/event` (streaming) and all API calls straight to the network, and never caches their responses.
3. Registration is skipped in dev and when the service worker API is missing.
4. Tests import the manifest JSON and the worker's cache-policy helper; they must fail if an API route is added to the precache list.

## Edge cases
- Offline reload shows the shell, not a cached transcript.
- `start_url` stays `/`; deep links are handled by the SPA router.
- Safe-area insets already come from `web-control-client` CSS; the manifest does not fight it.
