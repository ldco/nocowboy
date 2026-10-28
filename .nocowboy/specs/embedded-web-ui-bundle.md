---
feature_id: "embedded-web-ui-bundle"
status: "spec"
---

# Spec: Embedded web UI bundle — the binary serves a real SPA at /

## Feature
- **ID:** `embedded-web-ui-bundle`
- **Description:** Restore the app package and the build/embed pipeline so one binary serves the client at `/` with no CDN and no network.
- **Acceptance criteria:** `docs/roadmap.json` → `acceptance_criteria`

## Technical context
`src/server/shared/ui.ts` already resolves `nocowboy-web-ui.gen.ts`, applies a CSP, falls back to index.html and honours `NOCOWBOY_DISABLE_EMBEDDED_WEB_UI`. `packages/app` was removed and `packages/opencode/script/build.ts` had empty `buildWebConsole()`/`copyWebConsole()` stubs, so `/` answered 404.

## Files to change

| File | Change |
|------|--------|
| `packages/app/` | New SolidJS + Vite app: shell, routes, `index.html`, public assets |
| `packages/opencode/script/web-ui.ts` | Build the app and emit a hashed-asset manifest with `with { type: "file" }` imports |
| `packages/opencode/script/build.ts` | Real `buildWebConsole()`; manifest listed as a compile entrypoint |
| `packages/opencode/src/server/shared/ui.ts` | HTML-only SPA fallback, missing-asset 404, relative generated-manifest import |
| `package.json`, `bun.lock` | Register the `packages/app` workspace |

## Implementation steps

1. Build the SPA into `packages/app/dist` with hashed file names.
2. Emit `src/nocowboy/generated/web-ui.gen.ts` describing index.html and every asset.
3. Servе index.html at `/` with CSP; serve assets with their content types; fall back to index.html only for HTML requests and only for unknown client routes.
4. Keep `NOCOWBOY_DISABLE_EMBEDDED_WEB_UI=1` restoring 404 JSON.

## Edge cases
- Missing hashed asset → 404 JSON, never index.html.
- Unknown API-ish path with JSON Accept (or no Accept) → 404 JSON.
- Generated modules are not committed; a checked-in `.d.ts` keeps a fresh checkout typechecking.
