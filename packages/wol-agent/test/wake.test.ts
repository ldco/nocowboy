import { afterEach, describe, expect, test } from "bun:test"
import { createSocket } from "node:dgram"
import type { AddressInfo } from "node:net"
import { createApiClient } from "../../app/src/api/client"
import { ControlPlane } from "../../app/src/state/control-plane"
import {
  WAKE_COOLDOWN_MS,
  WolConfigError,
  configFromEnv,
  constantTimeEqual,
  createWakeServer,
  type WakeSender,
  type WakeServer,
} from "../src/index"
import { MAGIC_PACKET_SIZE, buildMagicPacket, parseMac } from "../src/packet"

const SECRET = "wake-secret-0123456789"
const MAC = "aa:bb:cc:dd:ee:ff"
const BROADCAST = "192.168.1.255"

type Sent = { packet: Uint8Array; address: string; port: number }

function env(overrides: Record<string, string | undefined> = {}) {
  return {
    WOL_AGENT_SECRET: SECRET,
    WOL_AGENT_MAC: MAC,
    WOL_AGENT_BROADCAST: BROADCAST,
    ...overrides,
  }
}

function config(overrides: Record<string, string | undefined> = {}) {
  return configFromEnv(env(overrides))
}

const servers: WakeServer[] = []
const controls: InstanceType<typeof ControlPlane>[] = []

afterEach(async () => {
  for (const control of controls.splice(0)) control.dispose()
  await Promise.all(servers.splice(0).map((server) => server.close()))
})

async function start(overrides: Record<string, string | undefined> = {}) {
  const sends: Sent[] = []
  let clock = 1_000_000
  let sendFailure: Error | undefined
  const send: WakeSender = async (packet, address, port) => {
    if (sendFailure) throw sendFailure
    sends.push({ packet: Uint8Array.from(packet), address, port })
  }
  const server = createWakeServer({
    config: config(overrides),
    send,
    now: () => clock,
  })
  servers.push(server)
  const address = await server.listen({ port: 0, host: "127.0.0.1" })
  return {
    url: `http://127.0.0.1:${address.port}`,
    sends,
    clock: () => clock,
    advance(ms: number) {
      clock += ms
    },
    failSends(error: Error | undefined) {
      sendFailure = error
    },
  }
}

function wake(url: string, init: RequestInit & { token?: string } = {}) {
  const { token = SECRET, headers, ...rest } = init
  return fetch(`${url}/wake`, {
    method: "POST",
    ...rest,
    headers: { authorization: `Bearer ${token}`, ...(headers as Record<string, string> | undefined) },
  })
}

describe("magic packet", () => {
  test("is 6 × 0xFF followed by the 6-byte MAC sixteen times", () => {
    const packet = buildMagicPacket(MAC)
    expect(packet.length).toBe(MAGIC_PACKET_SIZE)
    expect(packet.length).toBe(102)
    expect(Array.from(packet.slice(0, 6))).toEqual([0xff, 0xff, 0xff, 0xff, 0xff, 0xff])

    const mac = Array.from(parseMac(MAC))
    expect(mac).toEqual([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff])
    expect(Array.from(packet.slice(6))).toEqual(Array.from({ length: 16 }, () => mac).flat())
  })

  test("accepts colon, dash and bare forms, rejects anything else", () => {
    const expected = [0x0a, 0x1b, 0x2c, 0x3d, 0x4e, 0x5f]
    expect(Array.from(parseMac("0a:1b:2c:3d:4e:5f"))).toEqual(expected)
    expect(Array.from(parseMac("0A-1B-2C-3D-4E-5F"))).toEqual(expected)
    expect(Array.from(parseMac("0a1b2c3d4e5f"))).toEqual(expected)
    expect(() => parseMac("0a:1b:2c:3d:4e")).toThrow()
    expect(() => parseMac("zz:bb:cc:dd:ee:ff")).toThrow()
    expect(() => buildMagicPacket(new Uint8Array(5))).toThrow()
  })
})

describe("configuration", () => {
  test("normalises the MAC and freezes the whole config", () => {
    const value = config({ WOL_AGENT_MAC: "AA-BB-CC-DD-EE-FF", WOL_AGENT_PORT: "7" })
    expect(value.mac).toBe(MAC)
    expect(value.broadcast).toBe(BROADCAST)
    expect(value.port).toBe(7)
    expect(value.listenPort).toBe(4098)
    expect(value.cooldownMs).toBe(WAKE_COOLDOWN_MS)
    expect(value.cooldownMs).toBe(30_000)
    expect(value.allowedOrigin).toBe("*")
    expect(config({ WOL_AGENT_ALLOWED_ORIGIN: "http://workstation.local:4096" }).allowedOrigin).toBe(
      "http://workstation.local:4096",
    )
    expect(Object.isFrozen(value)).toBe(true)
  })

  test("names every missing variable in one actionable startup error", () => {
    let message = ""
    try {
      configFromEnv({})
    } catch (error) {
      expect(error).toBeInstanceOf(WolConfigError)
      message = (error as Error).message
    }
    expect(message).toContain("wake-on-lan agent is misconfigured")
    expect(message).toContain("WOL_AGENT_SECRET is missing")
    expect(message).toContain("WOL_AGENT_MAC is missing")
    expect(message).toContain("WOL_AGENT_BROADCAST is missing")
    expect(message).toContain("bun run --cwd packages/wol-agent start")
  })

  test("rejects a short secret, a malformed MAC, a bad broadcast and a bad port", () => {
    const failure = (overrides: Record<string, string | undefined>) => {
      try {
        configFromEnv(env(overrides))
        return ""
      } catch (error) {
        expect(error).toBeInstanceOf(WolConfigError)
        return (error as Error).message
      }
    }
    expect(failure({ WOL_AGENT_SECRET: "short" })).toContain("at least 16 non-space characters")
    expect(failure({ WOL_AGENT_SECRET: "                " })).toContain("at least 16 non-space characters")
    expect(failure({ WOL_AGENT_MAC: "nope" })).toContain('WOL_AGENT_MAC is not a MAC address: "nope"')
    expect(failure({ WOL_AGENT_BROADCAST: "999.1.1.1" })).toContain("not a usable IPv4 address")
    expect(failure({ WOL_AGENT_BROADCAST: "0.0.0.0" })).toContain("not a usable IPv4 address")
    expect(failure({ WOL_AGENT_PORT: "0" })).toContain("WOL_AGENT_PORT")
    expect(failure({ WOL_AGENT_LISTEN_PORT: "70000" })).toContain("WOL_AGENT_LISTEN_PORT")
  })
})

describe("POST /wake authentication", () => {
  test("constant-time comparison works for equal and different lengths", () => {
    expect(constantTimeEqual(SECRET, SECRET)).toBe(true)
    expect(constantTimeEqual(SECRET, `${SECRET}x`)).toBe(false)
    expect(constantTimeEqual("", SECRET)).toBe(false)
  })

  test("missing and wrong secrets are the same 401 and send nothing", async () => {
    const h = await start()

    const missing = await fetch(`${h.url}/wake`, { method: "POST" })
    const wrong = await wake(h.url, { token: "not-the-secret" })

    expect(missing.status).toBe(401)
    expect(wrong.status).toBe(401)
    const missingBody = await missing.text()
    const wrongBody = await wrong.text()
    expect(missingBody).toBe(wrongBody)
    expect(JSON.parse(wrongBody)).toEqual({ error: "unauthorized" })
    expect(h.sends).toHaveLength(0)
  })
})

describe("POST /wake", () => {
  test("sends exactly the configured packet and ignores request payloads", async () => {
    const h = await start()

    const response = await wake(h.url, {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mac: "de:ad:be:ef:00:01", broadcast: "10.0.0.255", port: 1234 }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ sent: true })

    expect(h.sends).toHaveLength(1)
    expect(h.sends[0].address).toBe(BROADCAST)
    expect(h.sends[0].port).toBe(9)
    expect(Array.from(h.sends[0].packet)).toEqual(Array.from(buildMagicPacket(MAC)))
  })

  test("query parameters cannot choose a different MAC or destination", async () => {
    const h = await start()
    const response = await wake(`${h.url}/wake?mac=de:ad:be:ef:00:01&broadcast=10.0.0.255&port=7`)
    expect(response.status).toBe(200)
    expect(h.sends).toHaveLength(1)
    expect(h.sends[0].address).toBe(BROADCAST)
    expect(h.sends[0].port).toBe(9)
    expect(Array.from(h.sends[0].packet)).toEqual(Array.from(buildMagicPacket(MAC)))
  })

  test("answers CORS preflight so the PWA can call the sidecar", async () => {
    const h = await start()
    const response = await fetch(`${h.url}/wake`, {
      method: "OPTIONS",
      headers: {
        origin: "http://workstation.local:4096",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization",
      },
    })
    expect(response.status).toBe(204)
    expect(response.headers.get("access-control-allow-origin")).toBe("*")
    expect(response.headers.get("access-control-allow-headers")).toContain("authorization")
    expect(response.headers.get("access-control-allow-methods")).toContain("POST")
    expect(h.sends).toHaveLength(0)
  })

  test("other methods and paths are rejected", async () => {
    const h = await start()
    const method = await fetch(`${h.url}/wake`, { headers: { authorization: `Bearer ${SECRET}` } })
    expect(method.status).toBe(405)
    expect(method.headers.get("allow")).toBe("POST")

    const path = await fetch(`${h.url}/other`, {
      method: "POST",
      headers: { authorization: `Bearer ${SECRET}` },
    })
    expect(path.status).toBe(404)
    expect(h.sends).toHaveLength(0)
  })

  test("the real UDP sender delivers the magic packet to the configured address and port", async () => {
    const receiver = createSocket("udp4")
    const messages: Buffer[] = []
    receiver.on("message", (message) => messages.push(Buffer.from(message)))
    await new Promise<void>((resolve) => receiver.bind(0, "127.0.0.1", () => resolve()))
    const { port } = receiver.address() as AddressInfo

    const server = createWakeServer({
      config: config({ WOL_AGENT_BROADCAST: "127.0.0.1", WOL_AGENT_PORT: String(port) }),
    })
    servers.push(server)
    try {
      const address = await server.listen({ port: 0, host: "127.0.0.1" })
      const response = await wake(`http://127.0.0.1:${address.port}`)
      expect(response.status).toBe(200)

      const deadline = Date.now() + 2_000
      while (messages.length === 0 && Date.now() < deadline) await Bun.sleep(10)
      expect(messages).toHaveLength(1)
      expect(Array.from(messages[0])).toEqual(Array.from(buildMagicPacket(MAC)))
    } finally {
      receiver.close()
    }
  })

  test("a UDP send failure is reported as 502 and does not consume the cooldown", async () => {
    const h = await start()
    h.failSends(new Error("network is down"))

    // The failure is logged on purpose; keep the test output clean.
    const logged = console.error
    console.error = () => undefined
    let failed: Response
    try {
      failed = await wake(h.url)
    } finally {
      console.error = logged
    }
    expect(failed.status).toBe(502)
    expect(await failed.json()).toEqual({ error: "wake failed" })

    h.failSends(undefined)
    const retried = await wake(h.url)
    expect(retried.status).toBe(200)
    expect(h.sends).toHaveLength(1)
  })
})

describe("rate limit", () => {
  test("allows one wake per 30 seconds with Retry-After, using the injected clock", async () => {
    const h = await start()

    expect((await wake(h.url)).status).toBe(200)
    expect(h.sends).toHaveLength(1)

    const second = await wake(h.url)
    expect(second.status).toBe(429)
    expect(second.headers.get("retry-after")).toBe("30")
    expect(await second.json()).toEqual({ error: "rate limited", retryAfterSeconds: 30 })
    expect(h.sends).toHaveLength(1)

    h.advance(10_000)
    const third = await wake(h.url)
    expect(third.status).toBe(429)
    expect(third.headers.get("retry-after")).toBe("20")
    expect(h.sends).toHaveLength(1)

    h.advance(20_000)
    const fourth = await wake(h.url)
    expect(fourth.status).toBe(200)
    expect(h.sends).toHaveLength(2)
  })
})

describe("PWA wake contract", () => {
  const failingFetch = (async () => {
    throw new TypeError("fetch failed")
  }) as unknown as typeof fetch

  test("Wake is offered only while the control server is unreachable", async () => {
    let down = true
    let clock = 2_000_000
    const api = createApiClient({
      baseUrl: "http://127.0.0.1:9",
      fetch: (async () => {
        if (down) throw new TypeError("fetch failed")
        return Response.json([])
      }) as unknown as typeof fetch,
    })
    const control = new ControlPlane({
      api,
      now: () => clock,
      wake: { url: "http://127.0.0.1:9", token: SECRET },
    })
    controls.push(control)
    control.setDirectory("/tmp/wake-demo")

    await control.refreshSessions()
    expect(control.getSnapshot().unreachable).toBe(true)
    expect(control.getSnapshot().wake.available).toBe(true)

    down = false
    await control.refreshSessions()
    expect(control.getSnapshot().unreachable).toBe(false)
    expect(control.getSnapshot().wake.available).toBe(false)
  })

  test("an HTTP error or an unreadable body does not count as unreachable", async () => {
    for (const response of [() => new Response("boom", { status: 500 }), () => new Response("not json")]) {
      const control = new ControlPlane({
        api: createApiClient({ baseUrl: "http://127.0.0.1:9", fetch: (async () => response()) as unknown as typeof fetch }),
        now: () => 1,
        wake: { url: "http://127.0.0.1:9", token: SECRET },
      })
      controls.push(control)
      control.setDirectory("/tmp/wake-demo")
      await control.refreshSessions()
      expect(control.getSnapshot().unreachable).toBe(false)
      expect(control.getSnapshot().wake.available).toBe(false)
    }
  })

  test("recognises Bun's ConnectionRefused error as unreachable", async () => {
    const refused = (async () => {
      throw Object.assign(new Error("Unable to connect. Is the computer able to access the url?"), {
        code: "ConnectionRefused",
      })
    }) as unknown as typeof fetch
    const control = new ControlPlane({
      api: createApiClient({ baseUrl: "http://127.0.0.1:9", fetch: refused }),
      now: () => 1,
      wake: { url: "http://127.0.0.1:9", token: SECRET },
    })
    controls.push(control)
    control.setDirectory("/tmp/wake-demo")
    await control.refreshSessions()
    expect(control.getSnapshot().unreachable).toBe(true)
    expect(control.getSnapshot().wake.available).toBe(true)
  })

  test("the Wake action carries the bearer token and mirrors the 30s cooldown", async () => {
    const h = await start()
    const control = new ControlPlane({
      api: createApiClient({ baseUrl: "http://127.0.0.1:9", fetch: failingFetch }),
      now: h.clock,
      wake: { url: h.url, token: SECRET },
    })
    controls.push(control)
    control.setDirectory("/tmp/wake-demo")
    await control.refreshSessions()
    expect(control.getSnapshot().unreachable).toBe(true)

    await control.wakeWorkstation()
    expect(h.sends).toHaveLength(1)
    expect(control.getSnapshot().wake.phase).toBe("sent")
    expect(control.getSnapshot().wake.retryAfterSeconds).toBe(30)

    // Client-side guard: no second HTTP request inside the cooldown.
    await control.wakeWorkstation()
    expect(h.sends).toHaveLength(1)

    h.advance(30_000)
    expect(control.getSnapshot().wake.retryAfterSeconds).toBe(0)
    await control.wakeWorkstation()
    expect(h.sends).toHaveLength(2)
  })

  test("a wrong sidecar token fails without sending a packet", async () => {
    const h = await start()
    const control = new ControlPlane({
      api: createApiClient({ baseUrl: "http://127.0.0.1:9", fetch: failingFetch }),
      now: h.clock,
      wake: { url: h.url, token: "wrong-secret-0123456789" },
    })
    controls.push(control)
    control.setDirectory("/tmp/wake-demo")
    await control.refreshSessions()

    await control.wakeWorkstation()
    expect(h.sends).toHaveLength(0)
    expect(control.getSnapshot().wake.phase).toBe("failed")
    expect(control.getSnapshot().wake.error).toContain("401")
  })

  test("a 429 from the sidecar is surfaced with its Retry-After", async () => {
    const h = await start()
    // Another client already woke the machine, so the sidecar is cooling down.
    expect((await wake(h.url)).status).toBe(200)

    const control = new ControlPlane({
      api: createApiClient({ baseUrl: "http://127.0.0.1:9", fetch: failingFetch }),
      now: h.clock,
      // cooldownMs: 0 disables the client guard so the 429 path is exercised.
      wake: { url: h.url, token: SECRET, cooldownMs: 0 },
    })
    controls.push(control)
    control.setDirectory("/tmp/wake-demo")
    await control.refreshSessions()

    await control.wakeWorkstation()
    expect(control.getSnapshot().wake.phase).toBe("failed")
    expect(control.getSnapshot().wake.error).toContain("rate limiting")
    expect(control.getSnapshot().wake.retryAfterSeconds).toBe(30)
    expect(h.sends).toHaveLength(1)
  })
})
