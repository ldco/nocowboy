import { afterEach, describe, expect, test } from "bun:test"
import { BuildIdentity } from "@/nocowboy/build-identity"
import { AttachRetry, attachWithRetry, classify, decide, probe } from "@/nocowboy/cli/cmd/tui/attach-retry"

const servers: Array<{ stop: (force?: boolean) => void }> = []

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
})

function serve(fetch: (request: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ port: 0, fetch })
  servers.push(server)
  return `http://127.0.0.1:${server.port}`
}

describe("attach retry policy", () => {
  test("classifies the SDK's SSE error text", () => {
    expect(classify(new Error("SSE failed: 404 Not Found"))).toEqual({
      kind: "http",
      status: 404,
      message: "SSE failed: 404 Not Found",
    })
    expect(classify(new Error("fetch failed")).kind).toBe("transport")
  })

  test("repeated 404 stops after the not-found budget", () => {
    const first = decide({ failure: { kind: "http", status: 404, message: "404" }, attempt: 1 })
    expect(first.action).toBe("retry")
    const second = decide({ failure: { kind: "http", status: 404, message: "404" }, attempt: 2 })
    expect(second.action).toBe("stop")
    if (second.action === "stop") expect(second.reason).toContain("does not know this session")
  })

  test("auth and other permanent codes never retry", () => {
    for (const status of [401, 403]) {
      const decision = decide({ failure: { kind: "http", status, message: `${status}` }, attempt: 1 })
      expect(decision.action).toBe("stop")
    }
  })

  test("5xx retries with exponential backoff up to the attempt cap", () => {
    const first = decide({ failure: { kind: "http", status: 503, message: "503" }, attempt: 1, bounds: { initial: 100 } })
    expect(first).toEqual({ action: "retry", delayMs: 100 })
    const third = decide({ failure: { kind: "http", status: 503, message: "503" }, attempt: 3, bounds: { initial: 100 } })
    expect(third).toEqual({ action: "retry", delayMs: 400 })
    const capped = decide({ failure: { kind: "transport", message: "down" }, attempt: 6, bounds: { maxAttempts: 6 } })
    expect(capped.action).toBe("stop")
  })

  test("a transport failure after a successful attach never gives up", () => {
    // A daemon restart is normal: a TUI that was attached must wait for it,
    // not exit its reconnect loop after 31 seconds.
    const late = decide({
      failure: { kind: "transport", message: "Unable to connect" },
      attempt: 99,
      bounds: { maxAttempts: 6, initial: 1_000, max: 30_000 },
      connected: true,
    })
    expect(late).toEqual({ action: "retry", delayMs: 30_000 })
  })

  test("build skew is permanent and never retried", () => {
    const decision = decide({ failure: { kind: "build", message: "client build A != server build B" }, attempt: 1 })
    expect(decision.action).toBe("stop")
    if (decision.action === "stop") expect(decision.reason).toContain("build")
  })
})

describe("attachWithRetry", () => {
  test("stops instead of accumulating sockets when the server does not know the session", async () => {
    let connects = 0
    const errors: Array<{ message: string; permanent: boolean }> = []
    const result = await attachWithRetry({
      probe: async () => ({ ok: true, identity: { buildId: BuildIdentity.id() } }),
      connect: async () => {
        connects += 1
        throw new Error("SSE failed: 404 Not Found")
      },
      onEvent: () => {},
      onError: (message, permanent) => errors.push({ message, permanent }),
      bounds: { initial: 1, max: 2, notFoundAttempts: 2, maxAttempts: 5 },
    })
    expect(result.stopped).toBe(true)
    expect(connects).toBe(2)
    expect(errors).toHaveLength(1)
    expect(errors[0].permanent).toBe(true)
  })

  test("stops on a build mismatch before opening any stream", async () => {
    let connects = 0
    const errors: string[] = []
    const result = await attachWithRetry({
      probe: async () => ({ ok: false, failure: { kind: "build", message: "client build A != server build B" } }),
      connect: async () => {
        connects += 1
        return (async function* () {})()
      },
      onEvent: () => {},
      onError: (message) => errors.push(message),
      bounds: { initial: 1, max: 2 },
    })
    expect(result.stopped).toBe(true)
    expect(connects).toBe(0)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain("build")
  })

  test("delivers events and lets the caller abort the loop", async () => {
    const controller = new AbortController()
    const events: number[] = []
    const result = await attachWithRetry<number>({
      signal: controller.signal,
      probe: async () => ({ ok: true, identity: { buildId: BuildIdentity.id() } }),
      connect: async () =>
        (async function* () {
          yield 1
          yield 2
        })(),
      onEvent: (event) => {
        events.push(event)
        if (event === 2) controller.abort()
      },
      onError: () => {},
      bounds: { initial: 1, max: 2 },
    })
    expect(events).toEqual([1, 2])
    expect(result.stopped).toBe(false)
    expect(result.connected).toBe(true)
  })

  test("reconnects after the stream dies instead of giving up", async () => {
    const controller = new AbortController()
    const events: string[] = []
    const errors: Array<{ message: string; permanent: boolean }> = []
    let connects = 0
    let probes = 0
    const result = await attachWithRetry<string>({
      signal: controller.signal,
      // The daemon goes down between the two streams: the probe fails once,
      // which must not end the loop, then succeeds again after a restart.
      probe: async () => {
        probes += 1
        return probes === 2
          ? ({ ok: false, failure: { kind: "transport", message: "Unable to connect" } } as const)
          : ({ ok: true, identity: { buildId: BuildIdentity.id() } } as const)
      },
      connect: async () => {
        connects += 1
        return (async function* () {
          yield connects === 1 ? "first" : "second"
          if (connects === 1) throw new Error("fetch failed")
        })()
      },
      onEvent: (event) => {
        events.push(event)
        if (event === "second") controller.abort()
      },
      onError: (message, permanent) => errors.push({ message, permanent }),
      bounds: { initial: 1, max: 2, maxAttempts: 2 },
    })
    expect(events).toEqual(["first", "second"])
    expect(connects).toBe(2)
    expect(errors).toHaveLength(0)
    expect(result.stopped).toBe(false)
  })
})

describe("probe", () => {
  test("accepts a server with the same build id", async () => {
    const url = serve(
      () =>
        new Response(
          JSON.stringify({
            healthy: true,
            version: "1.11.2",
            buildId: BuildIdentity.id(),
            buildTime: BuildIdentity.timestamp(),
            buildKind: "source",
            executableReplaced: false,
          }),
          { headers: { "content-type": "application/json" } },
        ),
    )
    const result = await probe({ url, timeoutMs: 15_000 })
    expect(result.ok).toBe(true)
  })

  test("refuses a foreign build", async () => {
    const url = serve(
      () =>
        new Response(
          JSON.stringify({
            healthy: true,
            version: "1.11.2",
            buildId: "some-other-build",
            buildTime: "x",
            buildKind: "release",
            executableReplaced: false,
          }),
          { headers: { "content-type": "application/json" } },
        ),
    )
    const result = await probe({ url, timeoutMs: 15_000 })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.failure.kind).toBe("build")
  })

  test("refuses a server whose executable was replaced on disk", async () => {
    const url = serve(
      () =>
        new Response(
          JSON.stringify({
            healthy: true,
            version: "1.11.2",
            buildId: BuildIdentity.id(),
            buildTime: "x",
            buildKind: "release",
            executableReplaced: true,
          }),
          { headers: { "content-type": "application/json" } },
        ),
    )
    const result = await probe({ url, timeoutMs: 15_000 })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failure.kind).toBe("identity")
      expect(result.failure.message).toContain("replaced")
    }
  })

  test("a 404 health check is a classified HTTP failure", async () => {
    const url = serve(() => new Response("not found", { status: 404 }))
    const result = await probe({ url, timeoutMs: 15_000 })
    expect(result.ok).toBe(false)
    if (!result.ok && result.failure.kind === "http") expect(result.failure.status).toBe(404)
  })

  test("exposes the pure policy on the namespace", () => {
    expect(AttachRetry.DEFAULT_BOUNDS.maxAttempts).toBeGreaterThan(0)
    expect(AttachRetry.decide).toBe(decide)
  })
})
