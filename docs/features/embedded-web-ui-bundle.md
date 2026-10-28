# Embedded web UI bundle

**Item:** `embedded-web-ui-bundle` (v1.7.0, P0)
**Status:** implemented

## What was wrong

The server side of the embedded web UI survived the fork:

- `packages/opencode/src/server/shared/ui.ts` imported a generated asset manifest,
  applied a CSP, fell back to `index.html` for client routes and honoured
  `NOCOWBOY_DISABLE_EMBEDDED_WEB_UI`.
- `packages/opencode/src/server/routes/instance/httpapi/server.ts` mounted it as the
  catch-all UI route.

But the client itself was gone. `packages/app` had been removed, `packages/opencode/script/build.ts`
contained empty `buildWebConsole()` / `copyWebConsole()` stubs and the generated manifest was
never produced. In a source checkout `import("nocowboy-web-ui.gen.ts")` failed and fell back to
`null`; in a release binary there was no embedded bundle at all. `GET /` answered
`404 {"error":"Not Found"}`, so `nocowboy web` opened a blank/404 page.

## What changed

### `packages/app` — a real SolidJS client

A minimal, real SPA (SolidJS + `@solidjs/router`, Vite, no CDN and no remote fonts):

| File | Purpose |
| --- | --- |
| `index.html` | document shell, inline `oc-theme-preload-script`, `<div id="root">` |
| `src/main.tsx` | mounts `<App />` and imports the stylesheet |
| `src/app.tsx` | routing shell (`/`, `/sessions/:id`, `*`) and shared layout |
| `src/routes/{home,session,not-found}.tsx` | route components |
| `src/index.css` | light/dark theme variables, layout, no external assets |
| `public/favicon.svg` | copied from the repo favicon |

The inline theme script keeps the `oc-theme-preload-script` id the server already knows how to
hash. `vite build` emits `dist/index.html`, one hashed JS chunk, one hashed CSS chunk and the
favicon.

### `packages/opencode/script/web-ui.ts` — manifest generator

`buildEmbeddedWebUI()` runs the Vite build and writes
`packages/opencode/src/nocowboy/generated/web-ui.gen.ts`:

```ts
import file_0 from "../../../../app/dist/assets/index-<hash>.js" with { type: "file" }
...
const files: Record<string, string> = {
  "assets/index-<hash>.js": file_0,
  ...
}
export default files
```

Bun resolves `with { type: "file" }` imports to real paths in a source checkout and embeds the
bytes as `/$bunfs/root/...` in a compiled executable. The generated `.ts` file is gitignored;
a checked-in `web-ui.gen.d.ts` keeps a fresh checkout typechecking before the first build.
The script also builds with `NODE_ENV=production` explicitly, because `bun test` preloads a
test environment and Vite would otherwise emit a larger development bundle.

### `packages/opencode/script/build.ts`

- `buildWebConsole()` now calls `buildEmbeddedWebUI()` before the target loop.
- The old empty `copyWebConsole()` sidecar step was removed: the manifest imports are embedded
  in the executable, so there is nothing to copy next to the binary.
- The generated manifest is listed as a bundle entrypoint in addition to being reachable from
  the literal dynamic import in `server/shared/ui.ts`.

### `packages/opencode/src/server/shared/ui.ts`

- The dynamic import now points at `../../nocowboy/generated/web-ui.gen`.
- Missing hashed assets (`assets/...`) return JSON 404 instead of the HTML shell.
- The SPA fallback is limited to browser navigation (`Accept: text/html`). API clients, and
  requests without that header, keep the JSON 404 contract, so an unknown API path is never turned into a
  200 HTML page.

## Verification

### Test suite

`bun test test/nocowboy/web-ui-embed.test.ts` (from `packages/opencode`) builds the app,
regenerates the manifest, then exercises the production `serveUIEffect` path:

```
Building web UI from .../packages/app
dist/index.html                  1.26 kB │ gzip:  0.68 kB
dist/assets/index-DKGtVjlP.css   3.05 kB │ gzip:  1.25 kB
dist/assets/index-COnPPr1a.js   32.50 kB │ gzip: 12.41 kB
✓ built in 451ms

6 pass
0 fail
41 expect() calls
Ran 6 tests across 1 file.
```

Covered assertions:

1. `GET /` → `200`, `text/html`, CSP with the exact SHA-256 of the inline theme script.
2. Every `/assets/...` URL referenced by `index.html` → `200`, correct `text/javascript` /
   `text/css`, bytes equal to the file in `packages/app/dist`.
3. `/sessions/demo`, `/settings/profile`, `/a/deep/client/route` → `200` + byte-identical
   `index.html`; `/session/ses_missing/extra` with `Accept: application/json` → `404` JSON;
   a matched API route registered before the catch-all also keeps its JSON 404.
4. `NOCOWBOY_DISABLE_EMBEDDED_WEB_UI=1` (parsed through `RuntimeFlags.defaultLayer`) → `/` and
   client routes return `404 {"error":"Not Found"}`.
5. Missing asset `/assets/index-does-not-exist.js` → JSON 404, not the HTML shell.

Regression tests for the server-side behaviour:

```
$ bun test test/server/httpapi-ui.test.ts test/nocowboy/console-ui.test.ts
11 pass
0 fail
32 expect() calls
```

### Release build and binary smoke test

```
$ cd packages/opencode
$ bun run script/build.ts --single --skip-install
Loaded 21 migrations
Prepared models snapshot from https://models.dev/api.json (233 providers, 8947 models)
Building web UI from .../packages/app
...
Embedded web UI: 4 files
building nocowboy-tui-linux-x64
copied 37 tree-sitter wasm files to .../dist/nocowboy-tui-linux-x64/bin/tree-sitter
patched interpreter for nocowboy-tui-linux-x64 -> /lib64/ld-linux-x86-64.so.2
Smoke test passed: 1.6.2
Models snapshot smoke test passed
```

The binary was started from an empty directory (`/tmp/nocowboy/empty`), with isolated XDG/HOME
directories, so it could not read `packages/app/dist` from the working tree:

```
$ /abs/path/dist/nocowboy-tui-linux-x64/bin/nocowboy serve --port 41875 --hostname 127.0.0.1
$ curl -sS -D - http://127.0.0.1:41875/
HTTP/1.1 200 OK
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-L6cP0/5hfTaJi7WzEWvlnq0/4rB3aSFj5nqxn7xbhqI='; ...
Content-Type: text/html
Content-Length: 1255
```

Asset bytes served by the binary match the build output exactly:

```
$ curl -sS http://127.0.0.1:41875/assets/index-COnPPr1a.js | sha256sum
6764027e485d3387abded8c6bd85812ab460c17ceac11e397047c065a3f78e3e
$ sha256sum packages/app/dist/assets/index-COnPPr1a.js
6764027e485d3387abded8c6bd85812ab460c17ceac11e397047c065a3f78e3e
```

Fallbacks on the same binary:

```
$ curl -H 'Accept: text/html' /sessions/demo     -> 200 text/html (same index.html)
$ curl -H 'Accept: application/json' /session/ses_missing/extra -> 404 application/json
$ curl /assets/index-missing.js                  -> 404 application/json
```

Disabled mode:

```
$ NOCOWBOY_DISABLE_EMBEDDED_WEB_UI=1 .../nocowboy serve --port 41874
$ curl /                    -> 404 application/json
$ curl -H 'Accept: text/html' /sessions/demo -> 404 application/json
```

### Quality gates

```
$ bun turbo typecheck --force
 Tasks:    13 successful, 13 total

$ bun run scripts/quality-ratchet.ts
empty catch blocks: 0 without an explanation (scanned 1)
as-any: 56 (baseline 60)
✅ quality ratchet passed

$ bun run scripts/ownership-manifest.ts --check
✅ ownership manifest in sync: 11 owned, 22 adapted, 6 generated patterns, 7 call sites
```

`packages/app/**` is already covered by the `packages/**` adapted pattern; no manifest change was
needed.

## Acceptance criteria verdict

| # | Requirement | Verdict | Evidence |
| --- | --- | --- | --- |
| 1 | `GET /` → 200 `text/html` from the embedded bundle with CSP | **PASS** | `web-ui-embed.test.ts` test 1; binary curl shows CSP + 1255-byte HTML |
| 2 | Every hashed asset referenced by `index.html` → 200 + correct content type | **PASS** | `web-ui-embed.test.ts` test 2; binary asset SHA-256 equals `packages/app/dist` |
| 3 | Unknown client routes → `index.html`; unknown API routes → 404 JSON | **PASS** | `web-ui-embed.test.ts` tests 3–5; binary curl for `/sessions/demo` and `/session/ses_missing/extra` |
| 4 | `NOCOWBOY_DISABLE_EMBEDDED_WEB_UI=1` restores 404 | **PASS** | `web-ui-embed.test.ts` test 6; compiled binary restarted with the env var returns 404 JSON |
| 5 | A release build embeds the assets; the binary serves `/` without the working tree | **PASS** | `build.ts --single --skip-install` output plus the empty-directory binary smoke test above |

## Notes for the next item

`packages/app/src/app.tsx` is the routing shell. The mobile client item can add routes and
components there without touching the embedding path; `buildWebConsole()` picks up whatever
Vite emits.
