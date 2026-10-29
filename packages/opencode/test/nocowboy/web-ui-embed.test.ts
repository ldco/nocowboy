import { createHash } from "node:crypto"
import path from "node:path"
import { afterAll, beforeAll, describe, expect } from "bun:test"
import { ConfigProvider, Effect, Layer } from "effect"
import {
  HttpClient,
  HttpClientResponse,
  HttpRouter,
  HttpServer,
  HttpServerResponse,
} from "effect/unstable/http"
import { AppFileSystem } from "@nocowboy/core/filesystem"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { serveUIEffect } from "../../src/server/shared/ui"
import { isPublicUIPath } from "../../src/server/shared/public-ui"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { buildEmbeddedWebUI, distDir } from "../../script/web-ui"
import { testEffect } from "../lib/effect"

type UIOptions = {
  env?: Record<string, string>
}

const testLayer = Layer.mergeAll(AppFileSystem.defaultLayer, RuntimeFlags.layer())

function uiApp(input: UIOptions = {}) {
  const flags = input.env
    ? RuntimeFlags.defaultLayer.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(input.env))))
    : RuntimeFlags.layer({ disableEmbeddedWebUi: false })

  const handler = HttpRouter.toWebHandler(
    HttpRouter.use((router) =>
      Effect.gen(function* () {
        const fs = yield* AppFileSystem.Service
        const client = yield* HttpClient.HttpClient
        const runtime = yield* RuntimeFlags.Service
        yield* router.add("*", "/*", (request) =>
          serveUIEffect(request, { fs, client, disableEmbeddedWebUi: runtime.disableEmbeddedWebUi }),
        )
      }),
    ).pipe(
      Layer.provide([
        AppFileSystem.defaultLayer,
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(HttpClientResponse.fromWeb(request, new Response("unexpected upstream fetch"))),
          ),
        ),
        flags,
        HttpServer.layerServices,
      ]),
    ),
    { disableLogger: true },
  ).handler

  return {
    request(input: string, init?: RequestInit) {
      return Effect.promise(
        (): Promise<Response> =>
          Promise.resolve(handler(new Request(new URL(input, "http://localhost"), init), HttpApiApp.context)),
      )
    },
  }
}

/**
 * Mirrors the production route tree: typed API routes are registered before the
 * catch-all UI route, so a matched API path keeps its JSON 404 even when the
 * caller is a browser.
 */
function apiFirstApp() {
  const handler = HttpRouter.toWebHandler(
    HttpRouter.use((router) =>
      Effect.gen(function* () {
        const fs = yield* AppFileSystem.Service
        const client = yield* HttpClient.HttpClient
        const runtime = yield* RuntimeFlags.Service
        yield* router.add("GET", "/session/:sessionID", () =>
          Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "Not Found" }, { status: 404 })),
        )
        yield* router.add("*", "/*", (request) =>
          serveUIEffect(request, { fs, client, disableEmbeddedWebUi: runtime.disableEmbeddedWebUi }),
        )
      }),
    ).pipe(
      Layer.provide([
        AppFileSystem.defaultLayer,
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(HttpClientResponse.fromWeb(request, new Response("unexpected upstream fetch"))),
          ),
        ),
        RuntimeFlags.layer({ disableEmbeddedWebUi: false }),
        HttpServer.layerServices,
      ]),
    ),
    { disableLogger: true },
  ).handler
  return (input: string, init?: RequestInit) =>
    Effect.promise(
      (): Promise<Response> =>
        Promise.resolve(handler(new Request(new URL(input, "http://localhost"), init), HttpApiApp.context)),
    )
}

const it = testEffect(testLayer)

beforeAll(async () => {
  // Build packages/app and regenerate src/nocowboy/generated/web-ui.gen.ts so the
  // suite exercises the real built assets, not a fixture.
  await buildEmbeddedWebUI()
})

const originalDisable = process.env.NOCOWBOY_DISABLE_EMBEDDED_WEB_UI

afterAll(() => {
  if (originalDisable === undefined) delete process.env.NOCOWBOY_DISABLE_EMBEDDED_WEB_UI
  else process.env.NOCOWBOY_DISABLE_EMBEDDED_WEB_UI = originalDisable
})

const html = (response: Response) => Effect.promise(() => response.text())
const bytes = (response: Response) => Effect.promise(() => response.arrayBuffer())

function sha(input: ArrayBuffer | string) {
  return createHash("sha256")
    .update(typeof input === "string" ? input : new Uint8Array(input))
    .digest("hex")
}

function assetPaths(document: string) {
  return [...document.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]!)
}

describe("embedded web UI bundle", () => {
  it.live("GET / serves index.html from the embedded bundle with a CSP", () =>
    Effect.gen(function* () {
      const app = uiApp()
      const response = yield* app.request("/", { headers: { accept: "text/html" } })

      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toContain("text/html")

      const document = yield* html(response)
      expect(document).toContain('<div id="root">')
      expect(document).toContain("NoCowboy")

      const inline = document.match(
        /<script\b(?![^>]*\bsrc\s*=)[^>]*\bid=(['"])oc-theme-preload-script\1[^>]*>([\s\S]*?)<\/script>/i,
      )
      expect(inline).not.toBeNull()

      const csp = response.headers.get("content-security-policy") ?? ""
      expect(csp).toContain("default-src 'self'")
      expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'")
      expect(csp).toContain(`'sha256-${createHash("sha256").update(inline![2]!).digest("base64")}'`)
      expect(csp).toContain("connect-src * data:")
    }),
  )

  it.live("every hashed asset referenced by index.html resolves with the built bytes and mime type", () =>
    Effect.gen(function* () {
      const app = uiApp()
      const document = yield* html(yield* app.request("/"))
      const assets = assetPaths(document)

      expect(assets.length).toBeGreaterThanOrEqual(2)

      for (const asset of assets) {
        expect(asset).toMatch(/^\/assets\/.+-[A-Za-z0-9_-]{8,}\.(js|css)$/)

        const response = yield* app.request(asset)
        expect(response.status).toBe(200)

        const type = response.headers.get("content-type") ?? ""
        if (asset.endsWith(".js")) expect(type).toContain("text/javascript")
        else expect(type).toContain("text/css")

        const served = yield* bytes(response)
        const expected = yield* Effect.promise(() => Bun.file(path.join(distDir, asset.slice(1))).arrayBuffer())
        expect(sha(served)).toBe(sha(expected))
      }

      // A manifest typo must 404 instead of returning the HTML shell with 200.
      const missing = yield* app.request("/assets/index-does-not-exist.js")
      expect(missing.status).toBe(404)
      expect(yield* Effect.promise(() => missing.json())).toEqual({ error: "Not Found" })
    }),
  )

  it.live("falls back to index.html for unknown client routes", () =>
    Effect.gen(function* () {
      const app = uiApp()
      const index = yield* html(yield* app.request("/"))

      for (const route of ["/sessions/demo", "/settings/profile", "/a/deep/client/route"]) {
        const response = yield* app.request(route, { headers: { accept: "text/html" } })
        expect(response.status).toBe(200)
        expect(response.headers.get("content-type")).toContain("text/html")
        expect(yield* html(response)).toBe(index)
      }
    }),
  )

  it.live("unknown API routes stay JSON 404 instead of receiving the SPA shell", () =>
    Effect.gen(function* () {
      const app = uiApp()
      for (const headers of [{ accept: "application/json" }, undefined]) {
        const response = yield* app.request("/session/ses_missing/extra", headers ? { headers } : undefined)

        expect(response.status).toBe(404)
        expect(response.headers.get("content-type")).toContain("application/json")
        expect(yield* Effect.promise(() => response.json())).toEqual({ error: "Not Found" })
      }
    }),
  )

  it.live("matched API routes keep their JSON 404 ahead of the UI fallback", () =>
    Effect.gen(function* () {
      const app = apiFirstApp()
      const response = yield* app("/session/ses_missing", { headers: { accept: "text/html" } })

      expect(response.status).toBe(404)
      expect(response.headers.get("content-type")).toContain("application/json")
      expect(yield* Effect.promise(() => response.json())).toEqual({ error: "Not Found" })
    }),
  )

  it.live("serves the installable PWA shell from the embedded bundle", () =>
    Effect.gen(function* () {
      const app = uiApp()

      for (const [asset, type] of [
        ["/manifest.webmanifest", "application/manifest+json"],
        ["/sw.js", "text/javascript"],
        ["/icon-192.png", "image/png"],
        ["/icon-512.png", "image/png"],
      ] as const) {
        const response = yield* app.request(asset)
        expect(response.status).toBe(200)
        expect(response.headers.get("content-type")).toContain(type)

        const served = yield* bytes(response)
        const expected = yield* Effect.promise(() => Bun.file(path.join(distDir, asset.slice(1))).arrayBuffer())
        expect(sha(served)).toBe(sha(expected))
      }

      // The worker is revalidated instead of served from a heuristic HTTP cache.
      const worker = yield* app.request("/sw.js")
      expect(worker.headers.get("cache-control")).toBe("no-cache")

      // A browser asking for the worker with `Accept: text/html` still gets the
      // worker, not the SPA shell: `/sw.js` is a direct embedded hit.
      const typed = yield* app.request("/sw.js", { headers: { accept: "text/html" } })
      expect(typed.headers.get("content-type")).toContain("text/javascript")
      expect(yield* html(typed)).not.toContain('id="root"')

      // The shipped worker carries the generated precache list, not placeholders.
      const source = yield* html(worker)
      expect(source).not.toContain("__SW_VERSION__")
      expect(source).not.toContain("__SW_PRECACHE__")
      expect(source).toContain("nocowboy-shell-")
    }),
  )

  it.live("keeps the auth-bypassing allowlist in sync with the shipped PWA assets", () =>
    Effect.gen(function* () {
      // Derived from the built manifest rather than a hand-written list: rename
      // an icon in `packages/app/public` without updating the server and this
      // fails here instead of silently 401-ing the browser during install.
      const manifest = (yield* Effect.promise(() =>
        Bun.file(path.join(distDir, "manifest.webmanifest")).json(),
      )) as { icons?: { src: string }[] }
      const icons = (manifest.icons ?? []).map((icon) => icon.src)
      expect(icons.length).toBeGreaterThanOrEqual(4)

      for (const pathname of ["/manifest.webmanifest", "/sw.js", "/favicon.svg", ...icons]) {
        expect([pathname, isPublicUIPath("GET", pathname)]).toEqual([pathname, true])
      }

      // The exemption is read-only: nothing may write through it.
      expect(isPublicUIPath("POST", "/manifest.webmanifest")).toBe(false)
    }),
  )

  it.live("NOCOWBOY_DISABLE_EMBEDDED_WEB_UI=1 restores the JSON 404", () =>
    Effect.gen(function* () {
      process.env.NOCOWBOY_DISABLE_EMBEDDED_WEB_UI = "1"
      // Feed RuntimeFlags from the real process environment, the same way the CLI does.
      const env = Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      )
      const app = uiApp({ env })

      for (const route of ["/", "/sessions/demo"]) {
        const response = yield* app.request(route, { headers: { accept: "text/html" } })
        expect(response.status).toBe(404)
        expect(response.headers.get("content-type")).toContain("application/json")
        expect(yield* Effect.promise(() => response.json())).toEqual({ error: "Not Found" })
      }
    }),
  )
})
