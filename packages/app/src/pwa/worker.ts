/**
 * Service worker runtime for the NoCowboy shell.
 *
 * `createWorker` takes the global scope as a parameter instead of reaching for
 * `self`, so `test/pwa.test.ts` can drive install/activate/fetch with a fake
 * scope and assert what is (and is not) written to the cache. The real worker
 * (`public/sw.js`) only binds this to `self`.
 *
 * Only `install` ever writes to the cache, and only with entries that passed
 * `assertShellPrecache`. API responses and `/event` frames are never stored.
 */
import { CACHE_PREFIX, SHELL_ENTRY, requestPlan, type RequestPlan } from "./cache-policy"

export type PrecacheConfig = {
  readonly version: string
  readonly precache: readonly string[]
}

type LifecycleEvent = { waitUntil(promise: Promise<unknown>): void }

export type InstallEvent = LifecycleEvent

export type FetchEvent = LifecycleEvent & {
  readonly request: Request
  respondWith(response: Response | Promise<Response>): void
}

export type WorkerScope = {
  readonly location: { readonly origin: string }
  readonly caches: CacheStorage
  readonly clients: { claim(): Promise<unknown> }
  skipWaiting(): Promise<unknown>
  addEventListener(type: "install" | "activate", listener: (event: LifecycleEvent) => void): void
  addEventListener(type: "fetch", listener: (event: FetchEvent) => void): void
}

/** Cache names are versioned, so a new build cannot read the old shell. */
export function cacheNameFor(version: string): string {
  return `${CACHE_PREFIX}${version}`
}

export async function precacheShell(scope: WorkerScope, name: string, precache: readonly string[]): Promise<void> {
  const cache = await scope.caches.open(name)
  await Promise.all(
    precache.map((path) =>
      // `cache: "reload"` bypasses the HTTP cache: the precache must match the
      // build that shipped this worker, not a stale copy the browser kept.
      cache.add(new Request(new URL(path, scope.location.origin).href, { cache: "reload" })),
    ),
  )
}

export async function pruneShellCaches(scope: WorkerScope, name: string): Promise<void> {
  const names = await scope.caches.keys()
  await Promise.all(
    names.filter((other) => other.startsWith(CACHE_PREFIX) && other !== name).map((other) => scope.caches.delete(other)),
  )
}

function offline(): Response {
  return new Response("NoCowboy is offline and the app shell is not cached yet.", {
    status: 503,
    headers: { "content-type": "text/plain; charset=utf-8" },
  })
}

export async function answerRequest(
  scope: WorkerScope,
  name: string,
  plan: Exclude<RequestPlan, "network">,
  request: Request,
): Promise<Response> {
  const cache = await scope.caches.open(name)

  // Navigations are network-first so a deploy is visible on the next launch;
  // the cached document is only the offline fallback.
  if (plan === "navigation") {
    try {
      return await fetch(request)
    } catch {
      return (await cache.match(new URL(SHELL_ENTRY, scope.location.origin).href)) ?? offline()
    }
  }

  return (await cache.match(request)) ?? (await fetch(request))
}

export function createWorker(scope: WorkerScope, config: PrecacheConfig): void {
  const name = cacheNameFor(config.version)

  scope.addEventListener("install", (event) => {
    event.waitUntil(precacheShell(scope, name, config.precache).then(() => scope.skipWaiting()))
  })

  scope.addEventListener("activate", (event) => {
    event.waitUntil(pruneShellCaches(scope, name).then(() => scope.clients.claim()))
  })

  scope.addEventListener("fetch", (event) => {
    const plan = requestPlan(event.request, config.precache, scope.location.origin)
    // API routes, `/event`, POSTs and cross-origin requests fall through to the
    // browser untouched: no respondWith, no cache read, no cache write.
    if (plan === "network") return
    event.respondWith(answerRequest(scope, name, plan, event.request))
  })
}
