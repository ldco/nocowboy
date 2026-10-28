import { afterEach, describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { NodeHttpServer } from "@effect/platform-node"
import { Effect, Layer, Option, Redacted, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpRouter } from "effect/unstable/http"
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/unstable/httpapi"
import { Flag } from "@nocowboy/core/flag/flag"
import { resolveNetworkOptionsNoConfig } from "../../src/cli/network"
import { ServerAuth } from "../../src/server/auth"
import { Server } from "../../src/server/server"
import { Authorization, authorizationLayer } from "../../src/server/routes/instance/httpapi/middleware/authorization"
import { testEffect } from "../lib/effect"

const original = {
  flagPassword: Flag.NOCOWBOY_SERVER_PASSWORD,
  flagUsername: Flag.NOCOWBOY_SERVER_USERNAME,
  envPassword: process.env.NOCOWBOY_SERVER_PASSWORD,
  envUsername: process.env.NOCOWBOY_SERVER_USERNAME,
}

afterEach(() => {
  Flag.NOCOWBOY_SERVER_PASSWORD = original.flagPassword
  Flag.NOCOWBOY_SERVER_USERNAME = original.flagUsername
  if (original.envPassword === undefined) delete process.env.NOCOWBOY_SERVER_PASSWORD
  else process.env.NOCOWBOY_SERVER_PASSWORD = original.envPassword
  if (original.envUsername === undefined) delete process.env.NOCOWBOY_SERVER_USERNAME
  else process.env.NOCOWBOY_SERVER_USERNAME = original.envUsername
})

function noPassword() {
  Flag.NOCOWBOY_SERVER_PASSWORD = undefined
  delete process.env.NOCOWBOY_SERVER_PASSWORD
}

const Api = HttpApi.make("server-auth-hardening").add(
  HttpApiGroup.make("probe")
    .add(
      HttpApiEndpoint.get("probe", "/probe", {
        success: Schema.String,
      }),
    )
    .middleware(Authorization),
)

const handlers = HttpApiBuilder.group(Api, "probe", (handlers) =>
  handlers.handle("probe", () => Effect.succeed("ok")),
)

const apiLayer = HttpRouter.serve(
  HttpApiBuilder.layer(Api).pipe(Layer.provide(handlers), Layer.provide(authorizationLayer)),
  { disableListenLog: true, disableLogger: true },
).pipe(Layer.provideMerge(NodeHttpServer.layerTest))

const secretLayer = ServerAuth.Config.layer({ password: Option.some("secret"), username: "nocowboy" })
const itSecret = testEffect(apiLayer.pipe(Layer.provide(secretLayer)))

const basic = (username: string, password: string) => `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`

const probe = (authorization?: string) =>
  HttpClientRequest.get("/probe").pipe(
    authorization ? HttpClientRequest.setHeader("authorization", authorization) : (request) => request,
    HttpClient.execute,
  )

describe("server bind policy", () => {
  test("refuses a non-loopback hostname without a password unless allow-insecure is set", async () => {
    noPassword()

    const unsafe = await Server.listen({ hostname: "0.0.0.0", port: 0 }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(unsafe).toBeInstanceOf(ServerAuth.InsecureBindError)
    expect(String(unsafe)).toContain("--allow-insecure")
    expect(String(unsafe)).toContain("NOCOWBOY_SERVER_PASSWORD")

    const ipv6 = await Server.listen({ hostname: "::", port: 0 }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(ipv6).toBeInstanceOf(ServerAuth.InsecureBindError)
  })

  test("prints the risk and the SSH tunnel alternative on an insecure startup", async () => {
    noPassword()
    const warnings: string[] = []
    const warn = console.warn
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map((value) => String(value)).join(" "))
    }
    let listener: Awaited<ReturnType<typeof Server.listen>> | undefined
    try {
      listener = await Server.listen({ hostname: "0.0.0.0", port: 0, allowInsecure: true })
    } finally {
      console.warn = warn
    }
    try {
      const output = warnings.join("\n")
      expect(output).toContain("SECURITY WARNING")
      expect(output).toContain("0.0.0.0")
      expect(output).toContain("plain HTTP")
      expect(output).toContain("SSH tunnel")
      expect(output).toContain("NOCOWBOY_SERVER_PASSWORD")
    } finally {
      await listener?.stop(true)
    }
  })

  test("exposes --allow-insecure through the shared network options", () => {
    const insecure = resolveNetworkOptionsNoConfig({
      port: 0,
      hostname: "0.0.0.0",
      mdns: false,
      "mdns-domain": "kilo.local",
      cors: [],
      "allow-insecure": true,
    })
    expect(insecure.allowInsecure).toBe(true)

    const secure = resolveNetworkOptionsNoConfig({
      port: 0,
      hostname: "127.0.0.1",
      mdns: false,
      "mdns-domain": "kilo.local",
      cors: [],
      "allow-insecure": false,
    })
    expect(secure.allowInsecure).toBe(false)
  })

  test("classifies loopback and network addresses", () => {
    for (const hostname of ["127.0.0.1", "localhost", "::1", "[::1]", "127.1.2.3", "api.localhost"]) {
      expect(ServerAuth.isLoopbackHostname(hostname)).toBe(true)
    }
    for (const hostname of ["0.0.0.0", "::", "192.168.1.10", "10.0.0.5", "nocowboy.example"]) {
      expect(ServerAuth.isLoopbackHostname(hostname)).toBe(false)
    }
  })

  test("keeps loopback development without a password working", async () => {
    noPassword()
    const listener = await Server.listen({ hostname: "127.0.0.1", port: 0 })
    try {
      const response = await fetch(new URL("/global/health", listener.url))
      expect(response.status).toBe(200)
    } finally {
      await listener.stop(true)
    }
  })
})

describe("password comparison", () => {
  test("uses a timing-safe comparison for the password", async () => {
    const source = await readFile(new URL("../../src/server/auth.ts", import.meta.url), "utf8")
    expect(source).toContain("timingSafeEqual")

    const config = { password: Option.some("correct horse"), username: "alice" }
    const credential = (username: string, password: string) => ({
      username,
      password: Redacted.make(password),
    })

    expect(ServerAuth.authorized(credential("alice", "correct horse"), config)).toBe(true)
    expect(ServerAuth.authorized(credential("alice", "wrong horse xx"), config)).toBe(false)
    expect(ServerAuth.authorized(credential("mallory", "correct horse"), config)).toBe(false)
  })
})

describe("authentication rate limiting", () => {
  itSecret.live("answers repeated failed Basic auth attempts with 429 and Retry-After", () =>
    Effect.gen(function* () {
      const statuses: number[] = []
      let retryAfter: string | undefined
      for (let attempt = 0; attempt < 6; attempt++) {
        const response = yield* probe(basic("nocowboy", "wrong"))
        statuses.push(response.status)
        if (response.status === 429) {
          retryAfter = response.headers["retry-after"]
          expect(Number(retryAfter)).toBeGreaterThanOrEqual(1)
        }
        yield* response.text
      }

      expect(statuses.slice(0, 4)).toEqual([401, 401, 401, 401])
      expect(statuses[4]).toBe(429)
      expect(statuses[5]).toBe(429)
      expect(retryAfter).toBeDefined()

      // Even a correct password is rejected while the client is blocked.
      const good = yield* probe(basic("nocowboy", "secret"))
      expect(good.status).toBe(429)
      yield* good.text
    }),
  )

  itSecret.live("still allows a correct password before the limit is reached", () =>
    Effect.gen(function* () {
      const failed = yield* probe(basic("nocowboy", "wrong"))
      yield* failed.text
      expect(failed.status).toBe(401)
      const response = yield* probe(basic("nocowboy", "secret"))
      expect(response.status).toBe(200)
    }),
  )
})
