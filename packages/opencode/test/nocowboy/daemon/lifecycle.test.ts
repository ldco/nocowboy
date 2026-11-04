import { afterEach, describe, expect, test } from "bun:test"
import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Daemon } from "../../../src/nocowboy/daemon/daemon"
import { tmpdir } from "../../fixture/fixture"

const original = {
  state: process.env.NOCOWBOY_TEST_DAEMON_STATE_DIR,
  log: process.env.NOCOWBOY_TEST_DAEMON_LOG_DIR,
}

const children: ChildProcess[] = []

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(child.pid, "SIGKILL")
      } catch {}
    }
  }
  if (original.state === undefined) delete process.env.NOCOWBOY_TEST_DAEMON_STATE_DIR
  else process.env.NOCOWBOY_TEST_DAEMON_STATE_DIR = original.state
  if (original.log === undefined) delete process.env.NOCOWBOY_TEST_DAEMON_LOG_DIR
  else process.env.NOCOWBOY_TEST_DAEMON_LOG_DIR = original.log
})

function dirs(root: string) {
  process.env.NOCOWBOY_TEST_DAEMON_STATE_DIR = path.join(root, "state")
  process.env.NOCOWBOY_TEST_DAEMON_LOG_DIR = path.join(root, "log")
  mkdirSync(process.env.NOCOWBOY_TEST_DAEMON_STATE_DIR, { recursive: true })
}

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function opts(root: string): Daemon.Options {
  return {
    hostname: "127.0.0.1",
    port: 0,
    mdns: false,
    mdnsDomain: "kilo.local",
    cors: [],
    command: [process.execPath, "--conditions=browser", path.join(process.cwd(), "src/index.ts")],
    env: {
      XDG_DATA_HOME: path.join(root, "xdg-data"),
      XDG_CONFIG_HOME: path.join(root, "xdg-config"),
      XDG_STATE_HOME: path.join(root, "xdg-state"),
      XDG_CACHE_HOME: path.join(root, "xdg-cache"),
      KILO_TEST_DAEMON_EPHEMERAL_PORT: "1",
    },
    timeout: 20_000,
  }
}

function spawnIgnoringTerm(marker: string, ready: string): ChildProcess {
  const script = `const fs = require("node:fs"); process.on("SIGTERM", () => fs.writeFileSync(${JSON.stringify(marker)}, "term")); fs.writeFileSync(${JSON.stringify(ready)}, "ready"); setInterval(() => {}, 1000)`
  const child = spawn(process.execPath, ["-e", script], { stdio: "ignore", detached: true })
  children.push(child)
  return child
}

function waitFor(condition: () => boolean, message: string, timeout = 5_000) {
  const started = Date.now()
  return new Promise<void>((resolve, reject) => {
    const check = () => {
      if (condition()) return resolve()
      if (Date.now() - started > timeout) return reject(new Error(message))
      setTimeout(check, 25)
    }
    check()
  })
}

describe("D1 — wait for real death before spawning", () => {
  test("a process that ignores SIGTERM receives SIGKILL after the grace period", async () => {
    await using tmp = await tmpdir()
    const marker = path.join(tmp.path, "sigterm.txt")
    const ready = path.join(tmp.path, "ready.txt")
    const child = spawnIgnoringTerm(marker, ready)
    const pid = child.pid
    if (!pid) throw new Error("child has no pid")
    await waitFor(() => existsSync(ready), "child never installed its SIGTERM handler")

    const dead = await Daemon.terminate(pid, false, { graceMs: 250, killMs: 3_000 })

    expect(dead).toBe(true)
    expect(alive(pid)).toBe(false)
    // The marker proves SIGTERM was delivered; death proves the escalation.
    expect(await Bun.file(marker).text()).toBe("term")
  }, 15_000)

  test("terminate sends SIGTERM then SIGKILL and only resolves after the process is gone", async () => {
    const signals: string[] = []
    let alive = true
    let time = 0
    const dead = await Daemon.terminate(424_242, false, {
      graceMs: 250,
      killMs: 250,
      deps: {
        alive: () => alive,
        signal: (_pid, signal) => {
          signals.push(signal)
          if (signal === "SIGKILL") alive = false
        },
        sleep: async (ms) => {
          time += ms
        },
        now: () => time,
      },
    })

    expect(dead).toBe(true)
    expect(signals).toEqual(["SIGTERM", "SIGKILL"])
  })

  test("waitDead polls until the pid is gone and does not return early", async () => {
    let calls = 0
    let time = 0
    const dead = await Daemon.waitDead(777, 1_000, {
      alive: () => {
        calls += 1
        return calls < 4
      },
      sleep: async (ms) => {
        time += ms
      },
      now: () => time,
    })

    expect(dead).toBe(true)
    expect(calls).toBe(4)
  })

  test("waitDead reports false when the pid is still alive past the timeout", async () => {
    let time = 0
    const dead = await Daemon.waitDead(777, 300, {
      alive: () => true,
      sleep: async (ms) => {
        time += ms
      },
      now: () => time,
    })

    expect(dead).toBe(false)
    expect(time).toBeGreaterThan(300)
  })

  test("run refuses to launch a new daemon while the recorded pid cannot be confirmed dead", async () => {
    await using tmp = await tmpdir()
    dirs(tmp.path)

    // A daemon state that points at this process, with a health endpoint that
    // answers 503. It is alive, so status() marks it stale, but it cannot be
    // terminated (we never signal ourselves). run() must refuse to spawn.
    const server = Bun.serve({
      port: 0,
      fetch: () => new Response("unavailable", { status: 503 }),
    })
    try {
      const state = {
        pid: process.pid,
        hostname: "127.0.0.1",
        port: server.port,
        url: `http://127.0.0.1:${server.port}`,
        username: "nocowboy",
        password: "nocowboy",
        token: Buffer.from("nocowboy:nocowboy").toString("base64"),
        version: "0.0.0",
        startedAt: new Date().toISOString(),
        log: "/tmp/fake-daemon.log",
      }
      writeFileSync(Daemon.file(), JSON.stringify(state))

      let error: unknown
      try {
        await Daemon.start(opts(tmp.path))
      } catch (err) {
        error = err
      }

      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toContain("refusing to start a second daemon")
      // The only record of the live daemon must survive the refused start.
      expect(await Daemon.read()).toMatchObject({ pid: process.pid })
    } finally {
      server.stop(true)
    }
  }, 20_000)
})
