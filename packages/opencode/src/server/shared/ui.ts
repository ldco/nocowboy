import { AppFileSystem } from "@nocowboy/core/filesystem"
import { Effect } from "effect"
import { HttpClient, HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { createHash } from "node:crypto"
import { ConsoleAssets } from "@/nocowboy/console/assets"

let embeddedUIPromise: Promise<Record<string, string> | null> | undefined

export const csp = (hash = "") =>
  `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'${hash ? ` 'sha256-${hash}'` : ""}; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; media-src 'self' data:; connect-src * data:`
export const DEFAULT_CSP = csp()

export function themePreloadHash(body: string) {
  return body.match(/<script\b(?![^>]*\bsrc\s*=)[^>]*\bid=(['"])oc-theme-preload-script\1[^>]*>([\s\S]*?)<\/script>/i)
}

export function cspForHtml(body: string) {
  const match = themePreloadHash(body)
  return csp(match ? createHash("sha256").update(match[2]).digest("base64") : "")
}

export function embeddedUI(disableEmbeddedWebUi: boolean) {
  if (disableEmbeddedWebUi) return Promise.resolve(null)
  return (embeddedUIPromise ??= import("../../nocowboy/generated/web-ui.gen")
    .then((module) => module.default as Record<string, string>)
    .catch(() => null))
}

function notFound() {
  return HttpServerResponse.jsonUnsafe({ error: "Not Found" }, { status: 404 })
}

/**
 * SPA fallback is for browser navigation. API clients that ask for JSON (or
 * curl an unknown endpoint with `Accept: application/json`) must keep the 404
 * JSON contract instead of receiving an HTML shell with status 200.
 */
function prefersHTML(request: HttpServerRequest.HttpServerRequest) {
  return (request.headers.accept ?? "").toLowerCase().includes("text/html")
}

function embeddedUIResponse(file: string, body: Uint8Array) {
  const mime = AppFileSystem.mimeType(file)
  const headers = new Headers({ "content-type": mime })
  if (mime.startsWith("text/html")) {
    headers.set("content-security-policy", cspForHtml(new TextDecoder().decode(body)))
  }
  // The service worker decides which shell is cached, so the browser must
  // revalidate it instead of heuristically reusing an older build.
  if (/[/\\]sw\.js$/.test(file)) headers.set("cache-control", "no-cache")
  return HttpServerResponse.raw(body, { headers })
}

export function serveEmbeddedUIEffect(
  requestPath: string,
  fs: AppFileSystem.Interface,
  embeddedWebUI: Record<string, string>,
) {
  const file = embeddedWebUI[requestPath.replace(/^\//, "")] ?? embeddedWebUI["index.html"] ?? null
  if (!file) return Effect.succeed(notFound())

  return fs.readFile(file).pipe(
    Effect.map((body) => embeddedUIResponse(file, body)),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(notFound())),
  )
}

export function serveUIEffect(
  request: HttpServerRequest.HttpServerRequest,
  services: { fs: AppFileSystem.Interface; client: HttpClient.HttpClient; disableEmbeddedWebUi: boolean },
) {
  return Effect.gen(function* () {
    const embeddedWebUI = yield* Effect.promise(() => embeddedUI(services.disableEmbeddedWebUi))
    const path = new URL(request.url, "http://localhost").pathname

    const asset = yield* Effect.promise(() => ConsoleAssets.resolve(path))
    if (asset && "file" in asset) {
      return yield* services.fs.readFile(asset.file).pipe(
        Effect.map((body) => embeddedUIResponse(asset.file, body)),
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(notFound())),
      )
    }
    if (asset?.missing) return notFound()

    if (embeddedWebUI) {
      const key = path.replace(/^\//, "")
      const direct = key === "" || embeddedWebUI[key] !== undefined
      if (!direct) {
        // A missing hashed asset is a deployment error, not a client route.
        if (key.startsWith("assets/")) return notFound()
        // Only browser navigation gets the SPA shell; API callers keep JSON 404.
        if (!prefersHTML(request)) return notFound()
      }
      return yield* serveEmbeddedUIEffect(path, services.fs, embeddedWebUI)
    }

    return notFound()
  })
}
