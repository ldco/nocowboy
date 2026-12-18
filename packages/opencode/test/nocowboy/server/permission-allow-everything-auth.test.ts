import { describe, expect, test } from "bun:test"
import { ConfigProvider, Layer } from "effect"
import { HttpRouter } from "effect/unstable/http"
import { HttpApiApp } from "../../../src/server/routes/instance/httpapi/server"
import { provideTestInstance, tmpdir } from "../../fixture/fixture"

function app(input?: { password?: string; username?: string }) {
  const env: Record<string, string> = {}
  if (input?.password) env.NOCOWBOY_SERVER_PASSWORD = input.password
  if (input?.username) env.NOCOWBOY_SERVER_USERNAME = input.username
  const handler = HttpRouter.toWebHandler(
    HttpApiApp.routes.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env)))),
    { disableLogger: true },
  ).handler
  return {
    request(input: string | URL | Request, init?: RequestInit) {
      return handler(
        input instanceof Request ? input : new Request(new URL(input, "http://localhost"), init),
        HttpApiApp.context,
      )
    },
  }
}

const authorization = (username: string, password: string) =>
  `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`

describe("AllowEverythingPermission HTTP auth", () => {
  test("requires auth for allow-everything even when the server has no password", async () => {
    const server = app()
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const response = await server.request("/permission/allow-everything", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-nocowboy-directory": tmp.path },
          body: JSON.stringify({ enable: true }),
        })
        expect(response.status).toBe(401)
      },
    })
  })

  test("handles allow-everything with a password and valid credentials", async () => {
    const password = `test-${crypto.randomUUID()}`
    const server = app({ password, username: "nocowboy" })
    const auth = authorization("nocowboy", password)
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const blocked = await server.request("/permission/allow-everything", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-nocowboy-directory": tmp.path },
          body: JSON.stringify({ enable: true }),
        })
        expect(blocked.status).toBe(401)

        const enable = await server.request("/permission/allow-everything", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-nocowboy-directory": tmp.path, authorization: auth },
          body: JSON.stringify({ enable: true }),
        })
        expect(enable.status).toBe(200)

        const disable = await server.request("/permission/allow-everything", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-nocowboy-directory": tmp.path, authorization: auth },
          body: JSON.stringify({ enable: false }),
        })
        expect(disable.status).toBe(200)
        expect(await disable.json()).toBe(true)
      },
    })
  })
})
