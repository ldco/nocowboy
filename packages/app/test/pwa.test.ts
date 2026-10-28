import { afterEach, describe, expect, test } from "bun:test"
import path from "node:path"
import { inflateSync } from "node:zlib"
import {
  CACHE_PREFIX,
  PwaPolicyError,
  SHELL_STATIC,
  assertShellPrecache,
  buildShellPrecache,
  isShellPath,
  requestPlan,
  shellAssetsFromHtml,
} from "../src/pwa/cache-policy"
import { shouldRegisterPwa, registerPwa, type PwaEnvironment } from "../src/pwa/register"
import { createWorker, cacheNameFor, type WorkerScope } from "../src/pwa/worker"

const APP = path.resolve(import.meta.dir, "..")
const PUBLIC = path.join(APP, "public")
const ORIGIN = "https://nocowboy.test"
const CACHE = cacheNameFor("v1")

const PRECACHE = [
  "/",
  "/index.html",
  "/favicon.svg",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/assets/index-abc12345.js",
  "/assets/index-abc12345.css",
]

/** Every route the instance API actually exposes; none may ever be cached. */
const API_ROUTES = [
  "/event",
  "/session",
  "/session/ses_1",
  "/session/ses_1/message",
  "/session/ses_1/abort",
  "/project",
  "/permission",
  "/permission/per_1/reply",
  "/question",
  "/question/que_1/reply",
  "/config",
  "/provider",
  "/global/health",
  "/file/content",
  "/find/file",
  "/pty/pty_1",
  "/sync/event",
  "/tui/append-prompt",
  "/mcp",
  "/experimental/workspace",
  "/doc",
  "/instance/dispose",
]

const file = (relative: string) => Bun.file(path.join(PUBLIC, relative))

// ---------------------------------------------------------------------------
// manifest + icons
// ---------------------------------------------------------------------------

type Icon = { src: string; sizes: string; type: string; purpose?: string }

type Manifest = {
  name?: string
  short_name?: string
  start_url?: string
  scope?: string
  display?: string
  theme_color?: string
  background_color?: string
  icons?: Icon[]
}

async function manifest(): Promise<Manifest> {
  return (await Bun.file(path.join(PUBLIC, "manifest.webmanifest")).json()) as Manifest
}

function pngSize(bytes: Uint8Array) {
  const magic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  expect([...bytes.slice(0, 8)]).toEqual(magic)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  expect(view.getUint32(8)).toBe(13) // IHDR length
  expect(String.fromCharCode(...bytes.slice(12, 16))).toBe("IHDR")
  return { width: view.getUint32(16), height: view.getUint32(20), bitDepth: bytes[24]!, colorType: bytes[25]! }
}

type RgbImage = { width: number; height: number; data: Uint8Array }

/** Minimal PNG decoder for the maskable-icon check (8-bit truecolour, no interlace). */
function decodeRgbPng(bytes: Uint8Array): RgbImage {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const idat: Uint8Array[] = []
  while (offset < bytes.length) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7])
    const start = offset + 8
    if (type === "IHDR") {
      width = view.getUint32(start)
      height = view.getUint32(start + 4)
      bitDepth = bytes[start + 8]
      colorType = bytes[start + 9]
    } else if (type === "IDAT") {
      idat.push(bytes.subarray(start, start + length))
    }
    offset = start + length + 4
    if (type === "IEND") break
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`unsupported PNG: depth ${bitDepth} color ${colorType}`)
  }
  const channels = colorType === 6 ? 4 : 3
  const raw = inflateSync(Buffer.concat(idat.map((chunk) => Buffer.from(chunk))))
  const stride = width * channels
  const data = new Uint8Array(width * height * channels)
  let previous = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const line = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride)
    const current = new Uint8Array(stride)
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? current[x - channels] : 0
      const up = previous[x]
      const upLeft = x >= channels ? previous[x - channels] : 0
      let value = line[x]
      if (filter === 1) value = (value + left) & 0xff
      else if (filter === 2) value = (value + up) & 0xff
      else if (filter === 3) value = (value + ((left + up) >> 1)) & 0xff
      else if (filter === 4) value = (value + paeth(left, up, upLeft)) & 0xff
      else if (filter !== 0) throw new Error(`unsupported PNG filter ${filter}`)
      current[x] = value
    }
    data.set(current, y * stride)
    previous = current
  }
  return { width, height, data }
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function pixel(image: RgbImage, x: number, y: number) {
  const channels = image.data.length / (image.width * image.height)
  const index = (y * image.width + x) * channels
  return { r: image.data[index], g: image.data[index + 1], b: image.data[index + 2] }
}

describe("web app manifest", () => {
  test("declares name, short_name, start_url, standalone display and theme colour", async () => {
    const m = await manifest()
    expect(m.name).toBe("NoCowboy")
    expect(m.short_name).toBe("NoCowboy")
    expect(m.start_url).toBe("/")
    expect(m.scope).toBe("/")
    expect(m.display).toBe("standalone")
    expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/i)
    expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/i)
    expect(m.description).toBeTruthy()
  })

  test("references 192 and 512 PNG icons with matching sizes and types", async () => {
    const m = await manifest()
    const icons = m.icons ?? []
    expect(icons.length).toBeGreaterThanOrEqual(2)

    for (const size of [192, 512]) {
      const icon = icons.find((entry) => entry.sizes === `${size}x${size}` && entry.purpose !== "maskable")
      expect(icon).toBeDefined()
      expect(icon!.type).toBe("image/png")
      expect(icon!.src).toMatch(/^\/icon-\d+\.png$/)
    }
  })

  test("every icon is a real, opaque PNG with the declared pixel size", async () => {
    const icons = (await manifest()).icons ?? []
    for (const icon of icons) {
      const bytes = new Uint8Array(await Bun.file(path.join(PUBLIC, icon.src.slice(1))).arrayBuffer())
      expect(bytes.byteLength).toBeGreaterThan(1_000) // not an empty placeholder

      const { width, height, bitDepth, colorType } = pngSize(bytes)
      expect(`${width}x${height}`).toBe(icon.sizes)
      expect(bitDepth).toBe(8)
      expect([0, 2, 3, 4, 6]).toContain(colorType)
      expect(colorType).not.toBe(4) // 4 = greyscale+alpha
      expect(colorType).not.toBe(6) // 6 = RGBA: transparent corners look black on iOS
    }
  })

  test("ships a maskable icon for both sizes with the artwork inside the safe zone", async () => {
    const icons = (await manifest()).icons ?? []
    for (const size of [192, 512]) {
      const icon = icons.find((entry) => entry.sizes === `${size}x${size}` && entry.purpose === "maskable")
      expect(icon).toBeDefined()
      expect(icon!.type).toBe("image/png")

      const bytes = new Uint8Array(await Bun.file(path.join(PUBLIC, icon!.src.slice(1))).arrayBuffer())
      const image = decodeRgbPng(bytes)
      expect(`${image.width}x${image.height}`).toBe(`${size}x${size}`)

      // Android crops a maskable icon to as little as 80% of the square. The
      // outer band must therefore be plain background and the artwork must stay
      // inside the safe zone, otherwise a future edit silently degrades the
      // launcher icon.
      const background = pixel(image, 0, 0)
      const border = Math.floor(size * 0.08)
      let minX = size
      let minY = size
      let maxX = -1
      let maxY = -1
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const color = pixel(image, x, y)
          if (color.r === background.r && color.g === background.g && color.b === background.b) continue
          if (x < minX) minX = x
          if (y < minY) minY = y
          if (x > maxX) maxX = x
          if (y > maxY) maxY = y
        }
      }
      expect(minX).toBeGreaterThanOrEqual(border)
      expect(minY).toBeGreaterThanOrEqual(border)
      expect(maxX).toBeLessThanOrEqual(size - 1 - border)
      expect(maxY).toBeLessThanOrEqual(size - 1 - border)

      const plain = icons.find((entry) => entry.sizes === `${size}x${size}` && entry.purpose !== "maskable")
      expect(icon!.src).not.toBe(plain!.src)
    }
  })

  test("index.html links the manifest, theme colour and a touch icon", async () => {
    const html = await Bun.file(path.join(APP, "index.html")).text()

    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"')
    expect(html).toContain('name="theme-color"')
    expect(html).toContain('rel="apple-touch-icon"')
    expect(html).toContain("viewport-fit=cover")
    expect(html).toContain('name="apple-mobile-web-app-capable"')
  })
})

// ---------------------------------------------------------------------------
// cache policy
// ---------------------------------------------------------------------------

describe("shell cache policy", () => {
  test("precaches the static shell and the hashed bundle assets", () => {
    const html = '<script type="module" src="/assets/index-abc12345.js"></script>'
    const entries = buildShellPrecache(html)

    for (const staticPath of SHELL_STATIC) expect(entries).toContain(staticPath)
    expect(entries).toContain("/assets/index-abc12345.js")
    expect(new Set(entries).size).toBe(entries.length)
    for (const route of API_ROUTES) expect(entries).not.toContain(route)
    expect(() => assertShellPrecache(entries)).not.toThrow()
  })

  test("rejects every real API route when added to the precache list", () => {
    for (const route of API_ROUTES) {
      expect(() => assertShellPrecache([...PRECACHE, route])).toThrow(PwaPolicyError)
      expect(isShellPath(route)).toBe(false)
    }
  })

  test("rejects external URLs and query-bearing entries", () => {
    for (const entry of ["https://evil.example/assets/app.js", "//evil.example/app.js", "assets/app.js"]) {
      expect(() => assertShellPrecache([entry])).toThrow(PwaPolicyError)
    }
    expect(() => assertShellPrecache(["/assets/index-abc.js?v=1"])).toThrow(PwaPolicyError)
    expect(() => assertShellPrecache(["/index.html#top"])).toThrow(PwaPolicyError)
  })

  test("derives assets from HTML and refuses data references in it", () => {
    const html = `
      <script type="module" src="/assets/index-abc12345.js"></script>
      <link rel="stylesheet" href="/assets/index-abc12345.css" />
      <link rel="manifest" href="/manifest.webmanifest" />
      <script src="/assets/index-abc12345.js"></script>
    `
    const assets = shellAssetsFromHtml(html)
    expect(assets).toEqual(["/assets/index-abc12345.js", "/assets/index-abc12345.css"])

    // A data reference in the shell document is never precached: only the
    // allowlisted shell paths survive `buildShellPrecache`.
    for (const html of ['<script src="/event"></script>', '<script src="/session/ses_1"></script>']) {
      const entries = buildShellPrecache(html)
      for (const route of API_ROUTES) expect(entries).not.toContain(route)
    }
  })

  test("plans network for API, SSE, POST and cross-origin requests; cache for shell assets", () => {
    const plan = (method: string, url: string, mode = "cors") => requestPlan({ method, url, mode }, PRECACHE, ORIGIN)

    for (const route of API_ROUTES) {
      expect(plan("GET", `${ORIGIN}${route}`)).toBe("network")
    }
    expect(plan("POST", `${ORIGIN}/assets/index-abc12345.js`)).toBe("network")
    expect(plan("GET", "https://evil.example/assets/index-abc12345.js")).toBe("network")
    expect(plan("GET", `${ORIGIN}/assets/not-precached-0000.js`)).toBe("network")

    expect(plan("GET", `${ORIGIN}/assets/index-abc12345.js`)).toBe("cache")
    expect(plan("GET", `${ORIGIN}/icon-192.png`)).toBe("cache")
    expect(plan("GET", `${ORIGIN}/index.html`)).toBe("cache")

    expect(plan("GET", `${ORIGIN}/`, "navigate")).toBe("navigation")
    expect(plan("GET", `${ORIGIN}/sessions/ses_1`, "navigate")).toBe("navigation")
  })
})

// ---------------------------------------------------------------------------
// service worker runtime (fake scope, fake caches, fake network)
// ---------------------------------------------------------------------------

type Handler = (event: unknown) => void

type Harness = {
  scope: WorkerScope
  cacheUrls: (name?: string) => string[]
  opens: string[]
  install: () => Promise<void>
  activate: () => Promise<void>
  fetch: (request: Request) => { responded: Promise<Response> | undefined; waitUntil: Promise<unknown>[] }
  push: (data: unknown) => Promise<void>
  click: (data: unknown) => Promise<void>
  notifications: { title: string; options: Record<string, unknown> }[]
  opened: string[]
  closed: number
  windows: { url: string; focus(): Promise<unknown>; navigate?(url: string): Promise<unknown> }[]
  calls: { skipWaiting: number; claim: number }
  network: { requests: Request[] }
}

function harness(handler: (request: Request) => Response | Promise<Response>): Harness {
  const listeners = new Map<string, Handler[]>()
  const stores = new Map<string, { entries: Map<string, Response>; adds: Request[] }>()
  const opens: string[] = []
  const calls = { skipWaiting: 0, claim: 0 }
  const network = { requests: [] as Request[] }
  const notifications: { title: string; options: Record<string, unknown> }[] = []
  const opened: string[] = []
  const windows: { url: string; focus(): Promise<unknown>; navigate?(url: string): Promise<unknown> }[] = []
  const state = { closed: 0 }

  const store = (name: string) => {
    let existing = stores.get(name)
    if (!existing) {
      existing = { entries: new Map(), adds: [] }
      stores.set(name, existing)
    }
    return existing
  }

  const caches = {
    async open(name: string) {
      opens.push(name)
      const current = store(name)
      return {
        async add(request: Request) {
          current.adds.push(request)
          network.requests.push(request)
          const response = await handler(request)
          if (!response.ok) throw new Error(`cache.add failed: ${request.url}`)
          current.entries.set(request.url, response.clone())
        },
        async put(request: Request, response: Response) {
          current.entries.set(request.url, response.clone())
        },
        async match(request: Request | string) {
          const key = typeof request === "string" ? new URL(request, ORIGIN).href : request.url
          const hit = current.entries.get(key)
          return hit ? hit.clone() : undefined
        },
        async delete(request: Request | string) {
          const key = typeof request === "string" ? new URL(request, ORIGIN).href : request.url
          return current.entries.delete(key)
        },
        async keys() {
          return [...current.entries.keys()].map((url) => new Request(url))
        },
        async addAll(requests: Request[]) {
          for (const request of requests) await this.add(request)
        },
      }
    },
    async keys() {
      return [...stores.keys()]
    },
    async delete(name: string) {
      return stores.delete(name)
    },
    async has(name: string) {
      return stores.has(name)
    },
    async match() {
      return undefined
    },
  } as unknown as CacheStorage

  const scope = {
    location: { origin: ORIGIN },
    caches,
    clients: {
      claim: async () => {
        calls.claim++
      },
      matchAll: async () => windows,
      openWindow: async (url: string) => {
        opened.push(url)
      },
    },
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => {
        notifications.push({ title, options })
      },
    },
    skipWaiting: async () => {
      calls.skipWaiting++
    },
    addEventListener: (type: string, listener: Handler) => {
      const list = listeners.get(type) ?? []
      list.push(listener)
      listeners.set(type, list)
    },
  } as unknown as WorkerScope

  const lifecycle = async (type: string) => {
    const pending: Promise<unknown>[] = []
    for (const listener of listeners.get(type) ?? []) {
      listener({
        waitUntil: (promise: Promise<unknown>) => {
          pending.push(promise)
        },
      })
    }
    await Promise.all(pending)
  }

  const dispatch = async (type: string, build: (waitUntil: (promise: Promise<unknown>) => void) => unknown) => {
    const pending: Promise<unknown>[] = []
    const waitUntil = (promise: Promise<unknown>) => {
      pending.push(promise)
    }
    for (const listener of listeners.get(type) ?? []) listener(build(waitUntil))
    await Promise.all(pending)
  }

  return {
    scope,
    opens,
    calls,
    network,
    notifications,
    opened,
    windows,
    get closed() {
      return state.closed
    },
    push: (data: unknown) =>
      dispatch("push", (waitUntil) => ({
        data: data === undefined ? null : { json: () => data, text: () => JSON.stringify(data) },
        waitUntil,
      })),
    click: (data: unknown) =>
      dispatch("notificationclick", (waitUntil) => ({
        notification: {
          data,
          close: () => {
            state.closed++
          },
        },
        waitUntil,
      })),
    cacheUrls: (name = CACHE) => [...(stores.get(name)?.entries.keys() ?? [])],
    install: () => lifecycle("install"),
    activate: () => lifecycle("activate"),
    fetch: (request: Request) => {
      let responded: Promise<Response> | undefined
      const waitUntil: Promise<unknown>[] = []
      for (const listener of listeners.get("fetch") ?? []) {
        listener({
          request,
          respondWith: (response: Response | Promise<Response>) => {
            responded = Promise.resolve(response)
          },
          waitUntil: (promise: Promise<unknown>) => {
            waitUntil.push(promise)
          },
        })
      }
      return { responded, waitUntil }
    },
  }
}

const realFetch = globalThis.fetch

function stubFetch(handler: (request: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  globalThis.fetch = handler as typeof fetch
}

afterEach(() => {
  globalThis.fetch = realFetch
})

function shellNetwork() {
  return (request: Request) => new Response(`shell:${new URL(request.url).pathname}`, { status: 200 })
}

describe("service worker", () => {
  test("install precaches exactly the shell list, bypassing the HTTP cache", async () => {
    const app = harness(shellNetwork())
    createWorker(app.scope, { version: "v1", precache: PRECACHE })

    await app.install()

    expect(app.opens).toContain(CACHE)
    expect(app.cacheUrls().sort()).toEqual(PRECACHE.map((url) => `${ORIGIN}${url}`).sort())
    expect(app.network.requests.map((request) => new URL(request.url).pathname)).toEqual(PRECACHE)
    expect(app.network.requests.every((request) => request.cache === "reload")).toBe(true)
    expect(app.calls.skipWaiting).toBe(1)
  })

  test("install fails instead of silently caching a broken shell", async () => {
    const app = harness((request) =>
      new URL(request.url).pathname === "/icon-512.png"
        ? new Response("missing", { status: 404 })
        : new Response("ok", { status: 200 }),
    )
    createWorker(app.scope, { version: "v1", precache: PRECACHE })

    await expect(app.install()).rejects.toThrow()
  })

  test("activate deletes older shell caches, keeps foreign caches, claims clients", async () => {
    const app = harness(shellNetwork())
    await app.scope.caches.open(`${CACHE_PREFIX}old`)
    await app.scope.caches.open(CACHE)
    await app.scope.caches.open("unrelated-cache")
    createWorker(app.scope, { version: "v1", precache: PRECACHE })

    await app.activate()

    expect([...await app.scope.caches.keys()].sort()).toEqual([CACHE, "unrelated-cache"])
    expect(app.calls.claim).toBe(1)
  })

  test("API and /event requests are never intercepted", async () => {
    const app = harness(shellNetwork())
    createWorker(app.scope, { version: "v1", precache: PRECACHE })
    await app.install()

    let networkCalls = 0
    stubFetch(async () => {
      networkCalls++
      return new Response("network", { status: 200 })
    })

    for (const route of API_ROUTES) {
      const { responded } = app.fetch(new Request(`${ORIGIN}${route}`))
      expect(responded).toBeUndefined()
    }
    const post = app.fetch(new Request(`${ORIGIN}/permission/per_1/reply`, { method: "POST" }))
    expect(post.responded).toBeUndefined()

    // Nothing leaked into the cache: it still holds exactly the shell.
    expect(app.cacheUrls().sort()).toEqual(PRECACHE.map((url) => `${ORIGIN}${url}`).sort())
    expect(networkCalls).toBe(0)
  })

  test("a precached asset is served from the cache without touching the network", async () => {
    const app = harness(shellNetwork())
    createWorker(app.scope, { version: "v1", precache: PRECACHE })
    await app.install()
    const requestsAfterInstall = app.network.requests.length

    stubFetch(async () => new Response("network", { status: 200 }))
    const { responded } = app.fetch(new Request(`${ORIGIN}/assets/index-abc12345.js`))

    expect(responded).toBeDefined()
    expect(await (await responded!).text()).toBe("shell:/assets/index-abc12345.js")
    expect(app.network.requests.length).toBe(requestsAfterInstall)
  })

  test("offline navigation falls back to the cached shell document", async () => {
    const app = harness(shellNetwork())
    createWorker(app.scope, { version: "v1", precache: PRECACHE })
    await app.install()

    stubFetch(async () => {
      throw new TypeError("fetch failed")
    })

    const { responded } = app.fetch(new Request(`${ORIGIN}/sessions/ses_1`, { mode: "navigate" }))
    expect(await (await responded!).text()).toBe("shell:/index.html")
    expect(app.cacheUrls()).not.toContain(`${ORIGIN}/sessions/ses_1`)
  })

  test("online navigation uses the network and caches nothing", async () => {
    const app = harness(shellNetwork())
    createWorker(app.scope, { version: "v1", precache: PRECACHE })
    await app.install()

    stubFetch(async () => new Response("<html>live transcript shell</html>", { status: 200 }))
    const { responded } = app.fetch(new Request(`${ORIGIN}/sessions/ses_1`, { mode: "navigate" }))

    expect(await (await responded!).text()).toContain("live")
    expect(app.cacheUrls()).not.toContain(`${ORIGIN}/sessions/ses_1`)
  })

  test("push shows a notification with a generic payload and exact deep link", async () => {
    const app = harness(shellNetwork())
    createWorker(app.scope, { version: "v1", precache: PRECACHE })

    await app.push({
      title: "Fix the parser",
      body: "Permission needed",
      url: "/sessions/ses_1?request=per_1&kind=permission",
      requestID: "per_1",
      kind: "permission",
      prompt: "SECRET PROMPT TEXT",
    })

    expect(app.notifications).toHaveLength(1)
    expect(app.notifications[0]!.title).toBe("Fix the parser")
    expect(app.notifications[0]!.options.body).toBe("Permission needed")
    expect(app.notifications[0]!.options.tag).toBe("per_1")
    expect(app.notifications[0]!.options.data).toEqual({
      url: "/sessions/ses_1?request=per_1&kind=permission",
    })
    // Only the whitelisted notification fields survive: extra prompt text is
    // dropped before it ever reaches the Notification API.
    expect(JSON.stringify(app.notifications[0]!.options)).not.toContain("SECRET")
    expect(app.cacheUrls()).toEqual([])
  })

  test("notificationclick focuses the app and navigates to the exact approval", async () => {
    const app = harness(shellNetwork())
    createWorker(app.scope, { version: "v1", precache: PRECACHE })
    const navigated: string[] = []
    let focused = 0
    app.windows.push({
      url: `${ORIGIN}/sessions`,
      focus: async () => {
        focused++
      },
      navigate: async (url: string) => {
        navigated.push(url)
      },
    })

    await app.click({ url: "/sessions/ses_1?request=per_1&kind=permission" })

    expect(focused).toBe(1)
    expect(navigated).toEqual([`${ORIGIN}/sessions/ses_1?request=per_1&kind=permission`])
    expect(app.opened).toEqual([])
    expect(app.closed).toBe(1)
  })

  test("notificationclick opens a window when the app is not running", async () => {
    const app = harness(shellNetwork())
    createWorker(app.scope, { version: "v1", precache: PRECACHE })

    await app.click({ url: "/sessions/ses_2?request=que_2&kind=question" })

    expect(app.opened).toEqual([`${ORIGIN}/sessions/ses_2?request=que_2&kind=question`])
  })

  test("a cross-origin notification URL falls back to the app root", async () => {
    const app = harness(shellNetwork())
    createWorker(app.scope, { version: "v1", precache: PRECACHE })

    await app.click({ url: "https://evil.example/steal" })
    expect(app.opened).toEqual([`${ORIGIN}/`])

    await app.push({ title: "x", body: "y", url: "https://evil.example/steal", requestID: "per_3" })
    expect((app.notifications[0]!.options.data as { url: string }).url).toBe("/")
  })

  test("push without a JSON payload shows nothing", async () => {
    const app = harness(shellNetwork())
    createWorker(app.scope, { version: "v1", precache: PRECACHE })

    await app.push(undefined)
    expect(app.notifications).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// the shipped worker source and its build placeholders
// ---------------------------------------------------------------------------

describe("public/sw.js", () => {
  test("is a thin binding: no policy, no data routes, only generated placeholders", async () => {
    const source = await file("sw.js").text()

    expect(source).toContain('from "../src/pwa/worker"')
    expect(source).toContain("__SW_VERSION__")
    expect(source).toContain("__SW_PRECACHE__")
    // The list is generated at build time; there is no hand-written array here
    // into which an API route could be added.
    expect(source.match(/precache:/g)).toHaveLength(1)
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
    expect(code).not.toMatch(/["']\/(?:event|session|project|permission|question)\b/)
  })
})

// ---------------------------------------------------------------------------
// registration
// ---------------------------------------------------------------------------

describe("service worker registration", () => {
  test("never registers outside production", () => {
    const env: PwaEnvironment = { production: false, protocol: "https:", serviceWorker: {} as ServiceWorkerContainer }
    expect(shouldRegisterPwa(env)).toBe(false)
  })

  test("skips when the service worker API is unavailable", () => {
    expect(shouldRegisterPwa({ production: true, protocol: "https:", serviceWorker: undefined })).toBe(false)
  })

  test("skips non-http(s) origins", () => {
    const serviceWorker = {} as ServiceWorkerContainer
    expect(shouldRegisterPwa({ production: true, protocol: "file:", serviceWorker })).toBe(false)
    expect(shouldRegisterPwa({ production: true, protocol: "https:", serviceWorker })).toBe(true)
  })

  test("registers /sw.js at the origin root in production", async () => {
    const calls: { url: string; scope?: string }[] = []
    const serviceWorker = {
      register: async (url: string, options?: RegistrationOptions) => {
        calls.push({ url, scope: options?.scope })
        return { scope: `${ORIGIN}/` } as ServiceWorkerRegistration
      },
    } as unknown as ServiceWorkerContainer

    const registration = await registerPwa({ production: true, protocol: "https:", serviceWorker })

    expect(registration).toBeDefined()
    expect(calls).toEqual([{ url: "/sw.js", scope: "/" }])
  })

  test("a rejecting container cannot break startup", async () => {
    const serviceWorker = {
      register: async () => {
        throw new Error("SecurityError")
      },
    } as unknown as ServiceWorkerContainer

    const warn = console.warn
    console.warn = () => {}
    try {
      expect(await registerPwa({ production: true, protocol: "https:", serviceWorker })).toBeUndefined()
    } finally {
      console.warn = warn
    }
  })
})
