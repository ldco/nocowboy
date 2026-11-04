import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { InstallationVersion } from "@nocowboy/core/installation/version"
import { BuildIdentity } from "../../../src/nocowboy/build-identity"
import { Daemon } from "../../../src/nocowboy/daemon/daemon"
import { tmpdir } from "../../fixture/fixture"

const original = process.env.NOCOWBOY_TEST_DAEMON_STATE_DIR

afterEach(() => {
  if (original === undefined) delete process.env.NOCOWBOY_TEST_DAEMON_STATE_DIR
  else process.env.NOCOWBOY_TEST_DAEMON_STATE_DIR = original
})

function seed(root: string, port: number) {
  process.env.NOCOWBOY_TEST_DAEMON_STATE_DIR = path.join(root, "state")
  mkdirSync(process.env.NOCOWBOY_TEST_DAEMON_STATE_DIR, { recursive: true })
  writeFileSync(
    Daemon.file(),
    JSON.stringify({
      pid: process.pid,
      hostname: "127.0.0.1",
      port,
      url: `http://127.0.0.1:${port}`,
      username: "nocowboy",
      password: "nocowboy",
      token: Buffer.from("nocowboy:nocowboy").toString("base64"),
      version: InstallationVersion,
      startedAt: new Date().toISOString(),
      log: "/tmp/fake-daemon.log",
    }),
  )
}

function healthy() {
  return Response.json({
    healthy: true,
    version: InstallationVersion,
    buildId: BuildIdentity.id(),
    buildTime: BuildIdentity.timestamp(),
    buildKind: BuildIdentity.kind(),
    executableReplaced: false,
  })
}

describe("D4 — one failed health probe is not proof of death", () => {
  test("a daemon that answers on the second retry is reused, not restarted", async () => {
    await using tmp = await tmpdir()
    let calls = 0
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        if (new URL(request.url).pathname !== "/global/health") return new Response("not found", { status: 404 })
        calls += 1
        return calls < 2 ? new Response("busy", { status: 503 }) : healthy()
      },
    })
    try {
      seed(tmp.path, server.port ?? 0)
      const status = await Daemon.status({ attempts: 3, retryMs: 10, timeoutMs: 500 })

      expect(calls).toBe(2)
      expect(status.running).toBe(true)
      expect(status.stale).toBe(false)
    } finally {
      server.stop(true)
    }
  })

  test("a consistently unhealthy daemon is stale after all retries", async () => {
    await using tmp = await tmpdir()
    let calls = 0
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        if (new URL(request.url).pathname !== "/global/health") return new Response("not found", { status: 404 })
        calls += 1
        return new Response("busy", { status: 503 })
      },
    })
    try {
      seed(tmp.path, server.port ?? 0)
      const status = await Daemon.status({ attempts: 3, retryMs: 10, timeoutMs: 500 })

      expect(calls).toBe(3)
      expect(status.running).toBe(false)
      expect(status.stale).toBe(true)
      expect(status.reason).toContain("3 attempts")
    } finally {
      server.stop(true)
    }
  })

  test("a slow first probe that times out is retried instead of marking the live process stale", async () => {
    await using tmp = await tmpdir()
    let calls = 0
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        if (new URL(request.url).pathname !== "/global/health") return new Response("not found", { status: 404 })
        calls += 1
        if (calls === 1) {
          await Bun.sleep(250)
          return healthy()
        }
        return healthy()
      },
    })
    try {
      seed(tmp.path, server.port ?? 0)
      const status = await Daemon.status({ attempts: 3, retryMs: 10, timeoutMs: 50 })

      expect(calls).toBe(2)
      expect(status.running).toBe(true)
      expect(status.stale).toBe(false)
    } finally {
      server.stop(true)
    }
  })
})
