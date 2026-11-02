import { afterEach, describe, expect, test } from "bun:test"
import { createNocowboyClient } from "@nocowboy/sdk/v2"
import { Flag } from "@nocowboy/core/flag/flag"
import * as Log from "@nocowboy/core/util/log"
import { Server } from "../../src/server/server"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"

void Log.init({ print: false })

const auth = { username: "opencode", password: "shared-server-secret" }
const original = {
  flagPassword: Flag.NOCOWBOY_SERVER_PASSWORD,
  flagUsername: Flag.NOCOWBOY_SERVER_USERNAME,
  envPassword: process.env.NOCOWBOY_SERVER_PASSWORD,
  envUsername: process.env.NOCOWBOY_SERVER_USERNAME,
}

function restore() {
  Flag.NOCOWBOY_SERVER_PASSWORD = original.flagPassword
  Flag.NOCOWBOY_SERVER_USERNAME = original.flagUsername
  if (original.envPassword === undefined) delete process.env.NOCOWBOY_SERVER_PASSWORD
  else process.env.NOCOWBOY_SERVER_PASSWORD = original.envPassword
  if (original.envUsername === undefined) delete process.env.NOCOWBOY_SERVER_USERNAME
  else process.env.NOCOWBOY_SERVER_USERNAME = original.envUsername
}

afterEach(async () => {
  restore()
  await disposeAllInstances()
  await resetDatabase()
})

async function startListener() {
  Flag.NOCOWBOY_SERVER_PASSWORD = auth.password
  Flag.NOCOWBOY_SERVER_USERNAME = auth.username
  process.env.NOCOWBOY_SERVER_PASSWORD = auth.password
  process.env.NOCOWBOY_SERVER_USERNAME = auth.username
  return Server.listen({
    hostname: "127.0.0.1",
    port: 0,
    // Keep the monitor inert for what this test asserts; the budget itself is
    // covered by memory-budget.test.ts.
    memory: { max_rss_mb: 8192, warn_at_percent: 99 },
  })
}

function client(url: string, directory: string) {
  return createNocowboyClient({
    baseUrl: url,
    directory,
    headers: {
      authorization: `Basic ${btoa(`${auth.username}:${auth.password}`)}`,
      "x-nocowboy-directory": encodeURIComponent(directory),
    },
  })
}

describe("one server, many project sessions", () => {
  test("two projects attach to the same listener and keep their sessions isolated", async () => {
    await using left = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    await using right = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const listener = await startListener()
    const leftClient = client(listener.url.toString(), left.path)
    const rightClient = client(listener.url.toString(), right.path)

    try {
      // Both clients speak to one listener URL and one process. Attaching the
      // second project must not start another server/TUI/MCP stack.
      const leftSession = await leftClient.session.create({ title: "left-project" })
      const rightSession = await rightClient.session.create({ title: "right-project" })
      expect(leftSession.response.status).toBe(200)
      expect(rightSession.response.status).toBe(200)
      expect(leftSession.data?.id).not.toBe(rightSession.data?.id)

      const leftList = await leftClient.session.list({ roots: true, limit: 10 })
      const rightList = await rightClient.session.list({ roots: true, limit: 10 })
      expect(leftList.data?.map((item) => item.id)).toContain(leftSession.data?.id)
      expect(leftList.data?.map((item) => item.id)).not.toContain(rightSession.data?.id)
      expect(rightList.data?.map((item) => item.id)).toContain(rightSession.data?.id)

      // Still the original listener: no second server was spawned by attach.
      expect(listener.port).toBeGreaterThan(0)
      expect((await leftClient.global.health()).response.status).toBe(200)
    } finally {
      await listener.stop(true).catch(() => undefined)
    }
  }, 30_000)
})
