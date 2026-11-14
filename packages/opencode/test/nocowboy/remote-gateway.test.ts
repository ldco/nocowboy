import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { asTestValue } from "../fixture/typed"
import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { Gateway } from "../../src/nocowboy-sessions/gateway"
import { RemoteWS } from "../../src/nocowboy-sessions/remote-ws"
import { RemoteSender } from "../../src/nocowboy-sessions/remote-sender"
import { clearInFlightCache } from "../../src/nocowboy-sessions/inflight-cache"
import { tmpdir } from "../fixture/fixture"
import { provide as provideInstance } from "../../src/nocowboy/instance"
import { Bus } from "../../src/bus"

// The gateway must be resolved at module load time for the env-driven
// `ingestDisabled` flags, so make sure the test process never disables ingest.
delete process.env["NOCOWBOY_DISABLE_SESSION_INGEST"]
delete process.env["NOCOWBOY_DISABLE_SHARE"]

const { Sessions } = await import("../../src/nocowboy-sessions/sessions")

const originalFetch = globalThis.fetch

function resetGatewayEnv() {
  delete process.env["NOCOWBOY_GATEWAY_URL"]
  delete process.env["NOCOWBOY_SESSION_INGEST_URL"]
  delete process.env["NOCOWBOY_REMOTE"]
  delete process.env["NOCOWBOY_API_KEY"]
}

function fakeConnection(): RemoteWS.Connection {
  return {
    connectionId: "test-connection",
    send() {},
    heartbeat: async () => {},
    close() {},
    get connected() {
      return true
    },
  }
}

function clearSessionCaches() {
  clearInFlightCache("nocowboy-sessions:token")
  clearInFlightCache("nocowboy-sessions:token-valid:tok")
  clearInFlightCache("nocowboy-sessions:client")
  clearInFlightCache("nocowboy-sessions:org")
}

beforeEach(() => {
  resetGatewayEnv()
  clearSessionCaches()
  globalThis.fetch = originalFetch
})

afterEach(() => {
  try {
    Sessions.disableRemote()
  } catch {
    // disableRemote publishes on the bus; it may run outside an instance context.
  }
  mock.restore()
  resetGatewayEnv()
  globalThis.fetch = originalFetch
})

describe("Gateway.resolve", () => {
  test("defaults to the NoCowboy relay gateway", () => {
    const resolved = Gateway.resolve({ env: {}, config: undefined })
    expect(resolved).toEqual({ url: Gateway.DEFAULT_URL, source: "default" })
    expect(Gateway.DEFAULT_URL).toBe("https://relay.nocowboy.dev")
    expect(Gateway.DEFAULT_URL.includes(["kilo"].join(""))).toBe(false)
  })

  test("environment overrides config, and config overrides the default", () => {
    expect(
      Gateway.resolve({ env: { NOCOWBOY_GATEWAY_URL: "https://env.example.test/" }, config: "https://config.test" }),
    ).toEqual({ url: "https://env.example.test", source: "env" })
    expect(
      Gateway.resolve({ env: { NOCOWBOY_SESSION_INGEST_URL: "https://legacy.test" }, config: "https://config.test" }),
    ).toEqual({ url: "https://legacy.test", source: "legacy-env" })
    expect(Gateway.resolve({ env: {}, config: "https://config.test/" })).toEqual({
      url: "https://config.test",
      source: "config",
    })
  })

  test("an explicitly empty value is an actionable error naming the setting", () => {
    expect(() => Gateway.resolve({ env: { NOCOWBOY_GATEWAY_URL: "" }, config: "https://ignored.test" })).toThrow(
      Gateway.ConfigError,
    )
    try {
      Gateway.resolve({ env: { NOCOWBOY_GATEWAY_URL: "" } })
      throw new Error("expected Gateway.resolve to throw")
    } catch (error) {
      expect(error).toBeInstanceOf(Gateway.ConfigError)
      const message = (error as Error).message
      expect(message).toContain("gateway_url")
      expect(message).toContain("NOCOWBOY_GATEWAY_URL")
      expect(message).toContain("NOCOWBOY_SESSION_INGEST_URL")
      expect(message).toContain(Gateway.DEFAULT_URL)
    }
  })

  test("malformed URLs are rejected before any socket is opened", () => {
    expect(() => Gateway.resolve({ env: { NOCOWBOY_GATEWAY_URL: "relay.nocowboy.dev" } })).toThrow(/not a valid/)
    expect(() => Gateway.resolve({ env: {}, config: "wss://relay.nocowboy.dev" })).toThrow(/http:\/\/ or https:\/\//)
    expect(() => Gateway.resolve({ env: { NOCOWBOY_GATEWAY_URL: "   " } })).toThrow(/is empty/)
    expect(() =>
      Gateway.resolve({ env: { NOCOWBOY_GATEWAY_URL: "https://relay.nocowboy.dev/?token=secret" } }),
    ).toThrow(/query string or fragment/)
  })

  test("classifies failures instead of collapsing everything into a bare 401", () => {
    const config = Gateway.classifyEnableFailure(
      new Gateway.ConfigError({ setting: "gateway_url", value: "", reason: '"gateway_url" is empty' }),
    )
    expect(config.status).toBe(400)
    expect(config.message).toContain("gateway_url")

    const auth = Gateway.classifyEnableFailure(
      new Error("Unable to enable remote: no NoCowboy credentials found. Run `nocowboy auth login`."),
    )
    expect(auth.status).toBe(401)
    expect(auth.message).toContain("nocowboy auth login")

    const other = Gateway.classifyEnableFailure(new Error("socket exploded"))
    expect(other.status).toBe(500)
    expect(other.message).toBe("socket exploded")
  })
})

describe("remote enable/status", () => {
  test("enabling without a configured gateway fails actionably and never connects", async () => {
    process.env["NOCOWBOY_GATEWAY_URL"] = ""
    const connect = spyOn(RemoteWS, "connect")

    await using tmp = await tmpdir()
    await provideInstance({
      directory: tmp.path,
      fn: async () => {
        await expect(Sessions.enableRemote()).rejects.toThrow(/gateway_url/)
        const status = Sessions.remoteStatus()
        expect(status.enabled).toBe(false)
        expect(status.connected).toBe(false)
        expect(status.lastError).toContain("gateway_url")
      },
    })

    expect(connect).not.toHaveBeenCalled()
  })

  test("status reports the configured URL, connection state and last error", async () => {
    process.env["NOCOWBOY_GATEWAY_URL"] = "https://relay.example.test/"
    process.env["NOCOWBOY_API_KEY"] = "tok"
    spyOn(Bus, "publish").mockResolvedValue(undefined as never)
    spyOn(RemoteSender, "create").mockReturnValue({ handle() {}, dispose() {} } as never)
    spyOn(RemoteWS, "connect").mockImplementation((options) => {
      options.onError?.("relay disconnected (code 1006); reconnecting")
      return fakeConnection()
    })
    globalThis.fetch = asTestValue<typeof fetch>(mock(async () => new Response(null, { status: 200 })))

    await using tmp = await tmpdir()
    await provideInstance({
      directory: tmp.path,
      fn: async () => {
        await Sessions.enableRemote()
        const report = await Sessions.remoteStatusReport()
        expect(report.url).toBe("https://relay.example.test")
        expect(report.source).toBe("env")
        expect(report.enabled).toBe(true)
        expect(report.connected).toBe(true)
        expect(report.lastError).toContain("relay disconnected (code 1006)")

        const text = Gateway.formatStatus(report)
        expect(text).toContain("Relay gateway: https://relay.example.test (env)")
        expect(text).toContain("Remote connection: enabled (connected)")
        expect(text).toContain("Last error: relay disconnected (code 1006)")
      },
    })
  })

  test("formatStatus shows the documented default and a disabled state", () => {
    const text = Gateway.formatStatus({
      url: Gateway.DEFAULT_URL,
      source: "default",
      enabled: false,
      connected: false,
    })
    expect(text).toContain(`Relay gateway: ${Gateway.DEFAULT_URL} (default)`)
    expect(text).toContain("Remote connection: disabled")
    expect(text).toContain("Last error: none")
  })
})

describe("reconnect backoff", () => {
  test("is bounded and logs every attempt", async () => {
    const calls: unknown[][] = []
    const log = {
      info: (...args: unknown[]) => calls.push(args),
      error: (...args: unknown[]) => calls.push(args),
      warn: (...args: unknown[]) => calls.push(args),
    }

    // Port 1 is never a relay: the socket fails before `onopen`, so the
    // backoff grows to its cap instead of resetting on a successful connect.
    const conn = RemoteWS.connect({
      url: "ws://127.0.0.1:1",
      getToken: async () => "tok",
      getSessions: async () => ({ sessions: [] }),
      log,
      heartbeat: 60_000,
      backoff: { initial: 15, max: 30 },
    })

    try {
      await Bun.sleep(260)
      type AttemptLog = { attempt: number; backoffMs: number; maxBackoffMs: number }
      type ScheduleLog = { attempt: number; delayMs: number; maxDelayMs: number }
      const attempts = calls
        .filter((c) => c[0] === "remote-ws connect attempt")
        .map((c) => c[1] as AttemptLog)
      const scheduled = calls
        .filter((c) => c[0] === "remote-ws reconnect scheduled")
        .map((c) => c[1] as ScheduleLog)

      expect(attempts.length).toBeGreaterThanOrEqual(3)
      expect(attempts[0].attempt).toBe(1)
      expect(attempts.map((a) => a.attempt)).toEqual(attempts.map((_, i) => i + 1))
      for (const a of attempts) {
        expect(a.backoffMs).toBeLessThanOrEqual(30)
        expect(a.maxBackoffMs).toBe(30)
      }

      expect(scheduled.length).toBeGreaterThanOrEqual(2)
      expect(scheduled.some((s) => s.delayMs === 15)).toBe(true)
      expect(scheduled.some((s) => s.delayMs === 30)).toBe(true)
      for (const s of scheduled) {
        expect(s.delayMs).toBeGreaterThan(0)
        expect(s.delayMs).toBeLessThanOrEqual(30)
        expect(s.delayMs).toBe(Math.min(s.delayMs, s.maxDelayMs))
      }
      expect(scheduled.at(-1)?.attempt ?? 0).toBeGreaterThanOrEqual(attempts.length)
    } finally {
      conn.close()
    }
  })

  test("rejects a non-WebSocket gateway URL", () => {
    const base = {
      getToken: async () => "tok",
      getSessions: async () => ({ sessions: [] }),
      log: { info() {}, error() {}, warn() {} },
    }
    expect(() => RemoteWS.connect({ ...base, url: "" })).toThrow(/invalid gateway URL/)
    expect(() => RemoteWS.connect({ ...base, url: "https://relay.nocowboy.dev" })).toThrow(/invalid gateway URL/)
  })
})

// Built at runtime so this file does not match its own audit.
const RELAY_HOST_NEEDLES = [
  ["kilosessions", "ai"].join("."),
  ["ingest", "kilo"].join("."),
  ["relay", "kilo"].join("."),
]

function findRelayHostOffenders(
  root: string,
  options: { skipFiles?: Set<string>; skipDirs?: Set<string> } = {},
): string[] {
  const skipFiles = options.skipFiles ?? new Set<string>()
  const skipDirs = options.skipDirs ?? new Set(["node_modules", ".git", ".nocowboy", ".turbo", "dist", "build"])
  const offenders: string[] = []

  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue
        walk(path.join(dir, entry.name))
        continue
      }
      if (!entry.isFile()) continue
      const file = path.join(dir, entry.name)
      if (skipFiles.has(file)) continue
      const buffer = readFileSync(file)
      if (buffer.includes(0)) continue
      const text = buffer.toString("utf8")
      if (RELAY_HOST_NEEDLES.some((needle) => text.toLowerCase().includes(needle))) {
        offenders.push(path.relative(root, file))
      }
    }
  }
  walk(root)
  return offenders
}

describe("tree-wide relay host audit", () => {
  test("no legacy Kilo relay/ingest hostname remains", () => {
    const root = path.resolve(import.meta.dir, "../../../..")
    expect(statSync(path.join(root, "package.json")).isFile()).toBe(true)

    // Generated roadmap data and changelog are immutable within this work item and
    // necessarily quote the bug being fixed.
    const skipFiles = new Set([
      path.join(root, "docs/roadmap.json"),
      path.join(root, "docs/roadmap-finished.json"),
      path.join(root, "docs/ROADMAP.md"),
      path.join(root, "docs/CHANGELOG.md"),
    ])
    // The human backlog is input and may quote the bug being fixed; it is not
    // shipped code.
    const skipDirs = new Set(["node_modules", ".git", ".nocowboy", ".turbo", "dist", "build", "backlog"])

    expect(findRelayHostOffenders(root, { skipFiles, skipDirs })).toEqual([])
  })

  test("detects bare and ingest/relay-prefixed legacy hosts", async () => {
    await using tmp = await tmpdir()
    const bare = RELAY_HOST_NEEDLES[0]
    const ingest = `${["ingest"].join("")}.${bare}`
    const relay = `${["relay"].join("")}.${bare}`
    await Bun.write(path.join(tmp.path, "bare.txt"), `see ${bare} now`)
    await Bun.write(path.join(tmp.path, "ingest.txt"), `see ${ingest} now`)
    await Bun.write(path.join(tmp.path, "relay.txt"), `see ${relay} now`)
    await Bun.write(path.join(tmp.path, "clean.txt"), "see relay.nocowboy.dev now")

    expect(findRelayHostOffenders(tmp.path).sort()).toEqual(["bare.txt", "ingest.txt", "relay.txt"])
  })

  test("openapi contract exposes the remote status fields and error surface", () => {
    const root = path.resolve(import.meta.dir, "../../../..")
    type OpenApiSpec = {
      paths: Record<
        string,
        Record<
          string,
          {
            responses: Record<
              string,
              { content: { "application/json": { schema: { $ref?: string; properties: Record<string, unknown> } } } }
            >
          }
        >
      >
      components: {
        schemas: Record<
          string,
          { properties: { data?: { properties: { message: { type: string } } }; gateway_url?: { type: string } } }
        >
      }
    }
    const spec = JSON.parse(readFileSync(path.join(root, "packages/sdk/openapi.json"), "utf8")) as OpenApiSpec
    const props = (path: string, method: string) =>
      Object.keys(spec.paths[path][method].responses["200"].content["application/json"].schema.properties)

    const statusFields = ["connected", "enabled", "lastError", "source", "url"]
    expect(props("/remote/enable", "post").sort()).toEqual(statusFields)
    expect(props("/remote/disable", "post").sort()).toEqual(statusFields)
    expect(props("/remote/status", "get").sort()).toEqual(statusFields)

    const enable = spec.paths["/remote/enable"].post.responses
    expect(Object.keys(enable).sort()).toEqual(["200", "400", "401", "500"])
    expect(enable["400"].content["application/json"].schema.$ref).toBe("#/components/schemas/RemoteEnableError")
    expect(enable["401"].content["application/json"].schema.$ref).toBe("#/components/schemas/RemoteAuthError")
    expect(enable["500"].content["application/json"].schema.$ref).toBe("#/components/schemas/RemoteFailureError")

    for (const name of ["RemoteEnableError", "RemoteAuthError", "RemoteFailureError"]) {
      expect(spec.components.schemas[name].properties.data?.properties.message.type).toBe("string")
    }
    expect(spec.components.schemas.Config.properties.gateway_url?.type).toBe("string")
  })

  test("relay code paths resolve the gateway through config", () => {
    const root = path.resolve(import.meta.dir, "../../../..")
    const sessions = readFileSync(path.join(root, "packages/opencode/src/nocowboy-sessions/sessions.ts"), "utf8")
    const importer = readFileSync(path.join(root, "packages/opencode/src/cli/cmd/import.ts"), "utf8")
    const config = readFileSync(path.join(root, "packages/opencode/src/config/config.ts"), "utf8")
    const remote = readFileSync(path.join(root, "packages/opencode/src/cli/cmd/remote.ts"), "utf8")

    expect(sessions).toContain("Gateway.resolve")
    expect(remote).toContain('option("status"')
    expect(remote).toContain("Gateway.formatStatus(await Sessions.remoteStatusReport())")
    expect(importer).toContain("Gateway.resolve")
    expect(config).toContain("gateway_url")
    expect(sessions).not.toContain('NOCOWBOY_SESSION_INGEST_URL"] ?? ""')
    const kiloHost = ["kilo", "ai"].join(".")
    expect(sessions.toLowerCase()).not.toContain(kiloHost)
    expect(importer.toLowerCase()).not.toContain(kiloHost)
  })
})
