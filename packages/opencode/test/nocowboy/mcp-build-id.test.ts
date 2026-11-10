// The MCP proxy outlives a harness upgrade: the pid stays alive while the
// executable it was started from is replaced on disk, and every tool call keeps
// running the old code. This is the 2026-11-09 incident: a shared NUTAUSIK
// daemon from 2026-11-08 answered with `no such column: feature_id` until a
// human ran `nocowboy mcp stop`.
//
// The build sidecar written at doStart is the only evidence of WHICH build the
// live proxy serves. The direction of the comparison is part of the contract:
// replace only a provably OLDER daemon. Replacing on every difference would let
// an old harness downgrade a newer daemon and let two live builds fight over
// one port (the skew class of 2026-11-04).

import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import net from "node:net"
import path from "node:path"
import { McpLifecycle, mcpDir, readBuild, replacement, shouldRestart } from "@/nocowboy/mcp/lifecycle"
import { tmpdir as tmpdirFixture } from "../fixture/fixture"

const savedDir = process.env.NOCOWBOY_MCP_DIR
const savedBuild = process.env.NOCOWBOY_BUILD_ID

// Release ids in the `resolveBuildId` shape: version + sha + build time.
const OLD = "1.26.6+aaaaaaa.2026-11-08T18:57:00.000Z"
const NEW = "1.27.1+bbbbbbb.2026-11-09T03:21:00.000Z"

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

describe("shouldRestart", () => {
  test("restarts a dead or absent daemon", () => {
    expect(shouldRestart({ running: false, recorded: NEW })).toBe("restart")
    expect(shouldRestart({ running: false })).toBe("restart")
  })

  test("restarts a live daemon only when its build is provably older", () => {
    // One-time migration: a daemon from before the sidecar has no recorded build.
    expect(shouldRestart({ running: true, recorded: undefined, current: NEW })).toBe("restart")
    expect(shouldRestart({ running: true, recorded: OLD, current: NEW })).toBe("restart")
    // Same build, or a newer daemon (this caller is the older one): reuse.
    expect(shouldRestart({ running: true, recorded: NEW, current: NEW })).toBe("reuse")
    expect(shouldRestart({ running: true, recorded: NEW, current: OLD })).toBe("reuse")
    // An unorderable id is never a restart reason (that would oscillate).
    expect(shouldRestart({ running: true, recorded: "custom-build", current: NEW })).toBe("reuse")
  })
})

describe("MCP daemon build identity", () => {
  test("replacements are one-directional: only a provably older build is replaced", () => {
    // No sidecar: the daemon predates this mechanism, so it is provably older.
    expect(replacement(undefined, OLD)).toBe("replace")
    // Version ordering.
    expect(replacement(OLD, NEW)).toBe("replace")
    expect(replacement(NEW, OLD)).toBe("keep")
    // Same version, embedded build time decides.
    expect(replacement("1.27.1+aaaaaaa.2026-11-08T18:57:00.000Z", NEW)).toBe("replace")
    expect(replacement("1.27.1+bbbbbbb.2026-11-09T03:21:00.000Z", NEW)).toBe("keep")
    expect(replacement(NEW, NEW)).toBe("keep")
    // An id that carries no orderable shape is never a replacement reason.
    expect(replacement("custom-build", NEW)).toBe("keep-unordered")
    expect(replacement(NEW, "custom-build")).toBe("keep-unordered")
  })

  test("startOne replaces an older daemon, never a newer one, and does not oscillate", async () => {
    await using tmp = await tmpdirFixture()
    process.env.NOCOWBOY_MCP_DIR = path.join(tmp.path, "mcp")

    // A stand-in server only has to stay alive; the proxy itself binds the port.
    const fake = path.join(tmp.path, "fake-mcp.mjs")
    await fs.writeFile(fake, "setInterval(() => {}, 1000)\n")
    const port = await freePort()
    const command = `"${process.execPath}" "${fake}"`
    const name = "stale-build"

    try {
      process.env.NOCOWBOY_BUILD_ID = OLD
      const first = await McpLifecycle.startOne(name, command, port)
      expect(first.running).toBe(true)
      expect(await readBuild(name)).toBe(OLD)
      expect((await McpLifecycle.status(name)).pid).toBe(first.pid)

      // Back-to-back from the same build reuses the daemon.
      expect((await McpLifecycle.startOne(name, command, port)).pid).toBe(first.pid)

      // The upgrade: the running proxy is older, this process is newer.
      process.env.NOCOWBOY_BUILD_ID = NEW
      const replaced = await McpLifecycle.startOne(name, command, port)
      expect(replaced.running).toBe(true)
      expect(replaced.pid).not.toBe(first.pid)
      expect(await readBuild(name)).toBe(NEW)
      expect((await McpLifecycle.status(name)).pid).toBe(replaced.pid)
      // The old process is gone — startOne stopped it, no `mcp stop` involved.
      expect(pidAlive(first.pid)).toBe(false)

      // A downgrade attempt (an older harness calling startOne) keeps the newer
      // daemon instead of rolling it back.
      process.env.NOCOWBOY_BUILD_ID = OLD
      const kept = await McpLifecycle.startOne(name, command, port)
      expect(kept.pid).toBe(replaced.pid)
      expect(await readBuild(name)).toBe(NEW)
      expect(pidAlive(replaced.pid)).toBe(true)

      // Two builds whose ids cannot be ordered do not replace each other: the
      // running daemon stays and the skew is logged.
      process.env.NOCOWBOY_BUILD_ID = "custom-build"
      const unordered = await McpLifecycle.startOne(name, command, port)
      expect(unordered.pid).toBe(replaced.pid)
      expect((await McpLifecycle.startOne(name, command, port)).pid).toBe(replaced.pid)

      // A daemon from before the sidecar existed is replaced once: the sidecar
      // ships with every build that can write it, so its absence proves the
      // daemon was built earlier.
      await fs.rm(buildSidecar(name), { force: true })
      process.env.NOCOWBOY_BUILD_ID = NEW
      const migrated = await McpLifecycle.startOne(name, command, port)
      expect(migrated.pid).not.toBe(replaced.pid)
      expect(await readBuild(name)).toBe(NEW)
      expect(pidAlive(replaced.pid)).toBe(false)
    } finally {
      await McpLifecycle.stopOne(name).catch(() => undefined)
    }
  }, 30_000)
})
