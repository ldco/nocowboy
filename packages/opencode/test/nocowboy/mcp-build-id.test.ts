// The MCP proxy outlives a harness upgrade: the pid stays alive while the
// executable it was started from is replaced on disk, and every tool call keeps
// running the old code. This is the 2026-11-09 incident: a shared NUTAUSIK
// daemon from 2026-11-08 answered with `no such column: feature_id` until a
// human ran `nocowboy mcp stop`.
//
// The build sidecar written at doStart is the only evidence of WHICH build the
// live proxy serves, so startOne must compare it with this process's build id
// and replace the daemon itself.

import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import { tmpdir } from "node:os"
import net from "node:net"
import path from "node:path"
import { McpLifecycle, buildMismatch, mcpDir, readBuild } from "@/nocowboy/mcp/lifecycle"
import { tmpdir as tmpdirFixture } from "../fixture/fixture"

const savedDir = process.env.NOCOWBOY_MCP_DIR
const savedBuild = process.env.NOCOWBOY_BUILD_ID

afterEach(async () => {
  if (savedDir === undefined) delete process.env.NOCOWBOY_MCP_DIR
  else process.env.NOCOWBOY_MCP_DIR = savedDir
  if (savedBuild === undefined) delete process.env.NOCOWBOY_BUILD_ID
  else process.env.NOCOWBOY_BUILD_ID = savedBuild
})

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (!address || typeof address === "string") {
        server.close()
        reject(new Error("no TCP address"))
        return
      }
      const port = address.port
      server.close(() => resolve(port))
    })
  })
}

function pidAlive(pid: number | null): boolean {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function buildSidecar(name: string): string {
  return path.join(mcpDir(), `${name}.build`)
}

describe("MCP daemon build identity", () => {
  test("a missing or different recorded build is a mismatch", () => {
    expect(buildMismatch("build-a", "build-a")).toBe(false)
    expect(buildMismatch("build-a", "build-b")).toBe(true)
    // A proxy that predates the sidecar cannot be proven current.
    expect(buildMismatch(undefined, "build-a")).toBe(true)
  })

  test("startOne replaces a daemon from another build without a manual kill", async () => {
    await using tmp = await tmpdirFixture()
    process.env.NOCOWBOY_MCP_DIR = path.join(tmp.path, "mcp")
    delete process.env.NOCOWBOY_BUILD_ID

    // A stand-in server only has to stay alive; the proxy itself binds the port.
    const fake = path.join(tmp.path, "fake-mcp.mjs")
    await fs.writeFile(fake, "setInterval(() => {}, 1000)\n")
    const port = await freePort()
    const command = `"${process.execPath}" "${fake}"`
    const name = "stale-build"

    try {
      process.env.NOCOWBOY_BUILD_ID = "build-one"
      const first = await McpLifecycle.startOne(name, command, port)
      expect(first.running).toBe(true)
      expect(await readBuild(name)).toBe("build-one")
      expect((await McpLifecycle.status(name)).pid).toBe(first.pid)

      // Back-to-back from the same build reuses the daemon.
      const reused = await McpLifecycle.startOne(name, command, port)
      expect(reused.pid).toBe(first.pid)

      // The upgrade: this process is build-two, the live proxy is build-one.
      process.env.NOCOWBOY_BUILD_ID = "build-two"
      const replaced = await McpLifecycle.startOne(name, command, port)
      expect(replaced.running).toBe(true)
      expect(replaced.pid).not.toBe(first.pid)
      expect(await readBuild(name)).toBe("build-two")
      expect((await McpLifecycle.status(name)).pid).toBe(replaced.pid)
      // The old process is gone — startOne stopped it, no `mcp stop` involved.
      expect(pidAlive(first.pid)).toBe(false)

      // A daemon from before the sidecar existed is also replaced: it cannot be
      // proven current, and guessing is what the incident punished.
      await fs.rm(buildSidecar(name), { force: true })
      const migrated = await McpLifecycle.startOne(name, command, port)
      expect(migrated.pid).not.toBe(replaced.pid)
      expect(await readBuild(name)).toBe("build-two")
      expect(pidAlive(replaced.pid)).toBe(false)
    } finally {
      await McpLifecycle.stopOne(name).catch(() => undefined)
    }
  }, 30_000)
})
