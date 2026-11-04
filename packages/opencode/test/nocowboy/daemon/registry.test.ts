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
  return {
    XDG_DATA_HOME: path.join(root, "xdg-data"),
    XDG_CONFIG_HOME: path.join(root, "xdg-config"),
    XDG_STATE_HOME: path.join(root, "xdg-state"),
    XDG_CACHE_HOME: path.join(root, "xdg-cache"),
    KILO_TEST_DAEMON_EPHEMERAL_PORT: "1",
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
    env: dirs(root),
    timeout: 20_000,
  }
}

function waitFor(condition: () => boolean, message: string, timeout = 10_000) {
  const started = Date.now()
  return new Promise<void>((resolve, reject) => {
    const check = () => {
      if (condition()) return resolve()
      if (Date.now() - started > timeout) return reject(new Error(message))
      setTimeout(check, 50)
    }
    check()
  })
}

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function spawnMarked(marked: boolean, script = `setInterval(() => {}, 1000)`): ChildProcess {
  const child = spawn(process.execPath, ["-e", script], {
    stdio: "ignore",
    detached: true,
    env: marked ? { ...process.env, KILOCODE_FEATURE: "daemon" } : process.env,
  })
  children.push(child)
  return child
}

function waitForPid(pid: number | undefined, timeout = 5_000) {
  const started = Date.now()
  return new Promise<number>((resolve, reject) => {
    const check = () => {
      if (!pid) return reject(new Error("child has no pid"))
      if (alive(pid)) return resolve(pid)
      if (Date.now() - started > timeout) return reject(new Error("child never started"))
      setTimeout(check, 25)
    }
    check()
  })
}

function exitedPid(): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" })
    const pid = child.pid
    child.once("exit", () => (pid ? resolve(pid) : reject(new Error("no pid"))))
    child.once("error", reject)
  })
}

describe("D2 — per-daemon registry + sweep", () => {
  test("sweep kills clientless daemons, drops dead entries and preserves a daemon with a client", async () => {
    await using tmp = await tmpdir()
    dirs(tmp.path)

    // 1. A registry entry whose process is already gone.
    const deadPid = await exitedPid()
    await Daemon.register({ pid: deadPid, port: 4097 })
    expect(existsSync(Daemon.registryFile(deadPid))).toBe(true)

    // 2. A live daemon with no clients (an orphan).
    const orphan = spawnMarked(false)
    const orphanPid = await waitForPid(orphan.pid)
    await Daemon.register({ pid: orphanPid, port: 4098, clients: 0 })

    // 3. A live daemon with a connected client (must survive).
    const used = spawnMarked(false)
    const usedPid = await waitForPid(used.pid)
    await Daemon.register({ pid: usedPid, port: 4099, clients: 1 })

    // 4. An env-marked daemon that is not in the registry at all.
    const untracked = spawnMarked(true)
    const untrackedPid = await waitForPid(untracked.pid)

    if (process.platform === "linux") {
      // The /proc scan is read-only; it must find the env-marked orphan.
      expect(await Daemon.scanProcDaemons()).toContain(untrackedPid)
    }

    const result = await Daemon.sweep({
      scan: async () => [untrackedPid],
      kill: (pid) => Daemon.terminate(pid, false, { graceMs: 300, killMs: 2_000 }),
    })

    expect(result.removed).toContain(deadPid)
    expect(result.killed).toContain(orphanPid)
    expect(result.killed).toContain(untrackedPid)
    expect(result.preserved).toContain(usedPid)

    expect(existsSync(Daemon.registryFile(deadPid))).toBe(false)
    expect(existsSync(Daemon.registryFile(orphanPid))).toBe(false)
    expect(existsSync(Daemon.registryFile(usedPid))).toBe(true)

    expect(alive(orphanPid)).toBe(false)
    expect(alive(untrackedPid)).toBe(false)
    expect(alive(usedPid)).toBe(true)
  }, 20_000)

  test("registry survives a malformed file and ignores a file whose name does not match its pid", async () => {
    await using tmp = await tmpdir()
    dirs(tmp.path)

    mkdirSync(Daemon.registryDir(), { recursive: true })
    await Bun.write(path.join(Daemon.registryDir(), "not-json.json"), "{ nope")
    writeRegistry(999_999, { pid: 111_111, port: 4097 })

    const entries = await Daemon.registry()

    expect(entries).toEqual([])
    expect(existsSync(path.join(Daemon.registryDir(), "not-json.json"))).toBe(false)
    expect(existsSync(path.join(Daemon.registryDir(), "999999.json"))).toBe(false)
  })

  test("a real daemon registers itself on start and self-terminates after its idle timeout", async () => {
    await using tmp = await tmpdir()
    const configDir = path.join(tmp.path, "xdg-config", "nocowboy")
    mkdirSync(configDir, { recursive: true })
    writeFileSync(path.join(configDir, "nocowboy.json"), JSON.stringify({ daemon: { idleTimeoutMinutes: 0.02 } }))

    const started = await Daemon.start(opts(tmp.path))
    const pid = started.state!.pid
    try {
      expect(existsSync(Daemon.registryFile(pid))).toBe(true)

      // 0.02 min = 1.2 s; no client ever attaches, so the watchdog must run
      // the normal shutdown path and remove the registry file.
      await waitFor(() => !alive(pid), "daemon did not self-terminate", 20_000)
      expect(alive(pid)).toBe(false)
      await waitFor(() => !existsSync(Daemon.registryFile(pid)), "registry entry was not removed", 5_000)
    } finally {
      await Daemon.stop().catch(() => undefined)
    }
  }, 30_000)

  test("touch updates the client count without losing identity fields", async () => {
    await using tmp = await tmpdir()
    dirs(tmp.path)

    const pid = await exitedPid()
    const entry = await Daemon.register({ pid, port: 4100, clients: 0 })
    await Daemon.touch(pid, { clients: 3 })

    const [updated] = await Daemon.registry()
    expect(updated.pid).toBe(pid)
    expect(updated.port).toBe(4100)
    expect(updated.startedAt).toBe(entry.startedAt)
    expect(updated.clients).toBe(3)
  })
})

function writeRegistry(name: number, data: unknown) {
  mkdirSync(Daemon.registryDir(), { recursive: true })
  writeFileSync(path.join(Daemon.registryDir(), `${name}.json`), JSON.stringify(data))
}
