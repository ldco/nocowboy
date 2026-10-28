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

export type PushEvent = LifecycleEvent & {
  readonly data: { json(): unknown; text(): string } | null
}

export type NotificationClickEvent = LifecycleEvent & {
  readonly notification: { close(): void; readonly data?: unknown }
}

export type WorkerClient = {
  readonly url: string
  focus(): Promise<unknown>
  navigate?(url: string): Promise<unknown>
}

export type WorkerScope = {
  readonly location: { readonly origin: string }
  readonly caches: CacheStorage
  readonly clients: {
    claim(): Promise<unknown>
    matchAll(options?: { type?: string; includeUncontrolled?: boolean }): Promise<WorkerClient[]>
    openWindow(url: string): Promise<unknown>
  }
  readonly registration: {
    showNotification(title: string, options?: Record<string, unknown>): Promise<unknown>
  }
  skipWaiting(): Promise<unknown>
  addEventListener(type: "install" | "activate", listener: (event: LifecycleEvent) => void): void
  addEventListener(type: "fetch", listener: (event: FetchEvent) => void): void
  addEventListener(type: "push", listener: (event: PushEvent) => void): void
  addEventListener(type: "notificationclick", listener: (event: NotificationClickEvent) => void): void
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

/**
 * A push payload may only carry a title, a generic body and the identifiers
 * needed to deep-link one approval. Anything else is ignored, so a compromised
 * or buggy sender cannot smuggle content into the notification UI.
 */
export type PushPayload = {
  readonly title: string
  readonly body: string
  readonly url: string
  readonly requestID?: string
  readonly kind?: string
}

export function parsePushPayload(data: unknown): PushPayload | undefined {
  if (!data || typeof data !== "object") return undefined
  const raw = data as Record<string, unknown>
  const text = (value: unknown, limit: number) => (typeof value === "string" ? value.slice(0, limit) : undefined)
  const title = text(raw.title, 120) ?? "NoCowboy"
  const body = text(raw.body, 200) ?? "Needs your attention"
  const url = text(raw.url, 512) ?? "/"
  const requestID = text(raw.requestID, 80)
  const kind = text(raw.kind, 24)
  return {
    title,
    body,
    url,
    ...(requestID ? { requestID } : {}),
    ...(kind ? { kind } : {}),
  }
}

/** Same-origin deep link, or `/` — a notification never opens another origin. */
export function notificationTarget(url: unknown, origin: string): string {
  if (typeof url !== "string" || url.length === 0) return "/"
  let parsed: URL
  try {
    parsed = new URL(url, origin)
  } catch {
    return "/"
  }
  if (parsed.origin !== origin) return "/"
  return `${parsed.pathname}${parsed.search}${parsed.hash}`
}

export function notificationOptions(payload: PushPayload, origin: string): Record<string, unknown> {
  return {
    body: payload.body,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: payload.requestID,
    data: { url: notificationTarget(payload.url, origin) },
  }
}

/**
 * Focus a tab that is already showing the app and navigate it to the exact
 * approval; otherwise open a new window. Both paths stay on this origin.
 */
export async function openNotificationTarget(scope: WorkerScope, target: string): Promise<void> {
  const url = new URL(target, scope.location.origin).href
  const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: true })
  for (const client of windows) {
    let sameOrigin = false
    try {
      sameOrigin = new URL(client.url).origin === scope.location.origin
    } catch {
      sameOrigin = false
    }
    if (!sameOrigin) continue
    try {
      if (client.navigate) await client.navigate(url)
      await client.focus()
      return
    } catch {
      // An uncontrolled window cannot be navigated; try the next one.
    }
  }
  await scope.clients.openWindow(url)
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

  // Push never touches the cache: a notification is transient UI, not shell.
  scope.addEventListener("push", (event) => {
    let data: unknown
    try {
      data = event.data?.json()
    } catch {
      data = undefined
    }
    const payload = parsePushPayload(data)
    if (!payload) return
    event.waitUntil(
      scope.registration.showNotification(payload.title, notificationOptions(payload, scope.location.origin)),
    )
  })

  scope.addEventListener("notificationclick", (event) => {
    const data = (event.notification.data ?? {}) as { url?: unknown }
    const target = notificationTarget(data.url, scope.location.origin)
    event.notification.close()
    event.waitUntil(openNotificationTarget(scope, target))
  })
}
