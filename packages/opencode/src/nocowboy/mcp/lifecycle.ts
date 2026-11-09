import * as os from "node:os"
import * as path from "node:path"
import * as fsp from "node:fs/promises"
import * as fs from "node:fs"
import { spawn } from "node:child_process"
import * as net from "node:net"
import { fileURLToPath } from "node:url"
import { Launcher } from "./launcher"
import { MemoryBudget } from "../budget"

const LIFECYCLE_DIR = path.dirname(fileURLToPath(import.meta.url))

async function findProxyPath(): Promise<string> {
  const candidates = [
    path.join(LIFECYCLE_DIR, "proxy-standalone.mjs"),
    path.join(path.dirname(process.execPath), "proxy-standalone.mjs"),
    path.join(os.homedir(), ".nocowboy", "proxy-standalone.mjs"),
  ]
  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  throw new Error("Cannot find proxy-standalone.mjs")
}

/**
 * Runtime directory for pid/port/log files. `NOCOWBOY_MCP_DIR` exists so tests
 * never write into the developer's home directory; production keeps the default.
 */
export function mcpDir(): string {
  return process.env.NOCOWBOY_MCP_DIR ?? path.join(os.homedir(), ".nocowboy", "mcp")
}

export interface McpProcessInfo {
  name: string
  pid: number | null
  running: boolean
  port: number
  url: string
}

async function ensureDir(): Promise<void> {
  await fsp.mkdir(mcpDir(), { recursive: true })
}

function pidFile(name: string): string {
  return path.join(mcpDir(), `${name}.pid`)
}

function logFile(name: string): string {
  return path.join(mcpDir(), `${name}.log`)
}

function portMapFile(): string {
  return path.join(mcpDir(), "ports.json")
}

/**
 * True only when `pid` is alive AND is the MCP proxy for THIS server.
 *
 * `process.kill(pid, 0)` alone is not enough: the pid file survives reboots and
 * Linux reuses PIDs, so an unrelated process can make a dead proxy look
 * "running". `startOne()` then returns without spawning, the port never
 * listens, and the remote MCP client fails once at bootstrap and never retries —
 * the session silently loses its nutausik_* tools.
 *
 * On Linux the proxy's own argv is the fingerprint
 * (`<port> <child command>`), so both the script name and the port are checked.
 * Platforms without /proc keep the plain liveness signal.
 */
export function proxyArgvMatches(argv: string[], port: number): boolean {
  return argv.some((arg) => arg.endsWith("proxy-standalone.mjs")) && argv.includes(String(port))
}

/**
 * True when `argv` is a proxy for a DIFFERENT port than `port`.
 *
 * The pid file is keyed by server name, not by port, so a port change (a port
 * collision handled elsewhere, a manual edit of ports.json) makes the old proxy
 * invisible to `status()`: it is "not running for this port", a new proxy is
 * spawned, and the old one keeps the MCP child alive forever. Every restart
 * added one more. Detecting the old proxy by its own argv is what lets the next
 * start replace it instead of accumulating it.
 */
export function proxyArgvForOtherPort(argv: string[], port: number): boolean {
  const index = argv.findIndex((arg) => arg.endsWith("proxy-standalone.mjs"))
  if (index < 0) return false
  const argvPort = Number(argv[index + 1])
  return Number.isInteger(argvPort) && argvPort > 0 && argvPort !== port
}

/**
 * Wait until something accepts TCP connections on `port`.
 *
 * `startOne` returns as soon as the detached proxy process is spawned; the
 * proxy binds its port a moment later. Connecting an MCP client before the
 * listener exists fails once and leaves the server in `failed`, which is why
 * the on-demand start path waits for readiness before connecting.
 */
export async function waitForPort(port: number, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const socket = net.connect({ host: "127.0.0.1", port })
      const done = (result: boolean) => {
        socket.removeAllListeners()
        socket.destroy()
        resolve(result)
      }
      socket.once("connect", () => done(true))
      socket.once("error", () => done(false))
      socket.setTimeout(500, () => done(false))
    })
    if (ok) return true
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return false
}

async function isRunning(pid: number, port: number): Promise<boolean> {
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  const cmdline = await fsp.readFile(`/proc/${pid}/cmdline`, "utf-8").catch(() => "")
  if (!cmdline) return true
  return proxyArgvMatches(cmdline.split("\0").filter(Boolean), port)
}

export namespace McpLifecycle {
  export async function status(name: string): Promise<McpProcessInfo> {
    const ports = await readPorts()
    const port = ports[name] ?? 0
    const url = port ? `http://127.0.0.1:${port}/mcp` : ""
    const pidStr = await fsp.readFile(pidFile(name), "utf-8").catch(() => "")
    const pid = pidStr.trim() ? Number(pidStr.trim()) : null
    const running = pid ? await isRunning(pid, port) : false
    return { name, pid, running, port, url }
  }

  // In-flight single-flight guard: two parallel startOne() calls for the same name
  // used to race (both saw "not running") and spawn duplicate proxies on one port.
  const starting = new Map<string, Promise<McpProcessInfo>>()

  export async function startOne(name: string, command: string, port: number): Promise<McpProcessInfo> {
    const existing = await status(name)
    if (existing.running) return existing

    const prior = starting.get(name)
    if (prior) return prior

    const task = doStart(name, command, port)
    starting.set(name, task)
    try {
      return await task
    } finally {
      starting.delete(name)
    }
  }

  async function doStart(name: string, command: string, port: number): Promise<McpProcessInfo> {
    const existing = await status(name)
    if (existing.running) return existing

    // A new proxy is a new process: it is exactly the kind of "heavy subsystem"
    // the memory budget refuses once RSS is over the ceiling. Reusing an existing
    // proxy above still succeeds, so a second session is never blocked by this.
    const gate = MemoryBudget.guardHeavy(`MCP server "${name}"`)
    if (!gate.ok) {
      await ensureDir()
      await fsp
        .appendFile(logFile(name), `${new Date().toISOString()} ${gate.reason ?? "memory budget exceeded"}
`)
        .catch(() => {})
      throw new Error(gate.reason ?? `Memory budget exceeded; refusing to start MCP server "${name}".`)
    }

    await ensureDir()
    // Replace a proxy recorded for the same name but a different port: it can
    // never serve this start, and leaving it alive accumulates one MCP child per
    // changed port.
    await stopRecordedProxy(name, port)
    const logPath = logFile(name)
    const logFd = fs.openSync(logPath, "a")
    const cmd = command

    const proxyPath = await findProxyPath()
    const child = spawn("node", [proxyPath, String(port), cmd], {
      stdio: ["ignore", logFd, logFd],
      detached: true,
    })
    child.unref()

    await fsp.writeFile(pidFile(name), String(child.pid ?? ""))
    await savePort(name, port)
    return { name, pid: child.pid ?? null, running: true, port, url: `http://127.0.0.1:${port}/mcp` }
  }

  async function stopRecordedProxy(name: string, keepPort: number): Promise<void> {
    const pidStr = await fsp.readFile(pidFile(name), "utf-8").catch(() => "")
    const pid = Number(pidStr.trim())
    if (!Number.isInteger(pid) || pid <= 0) return
    const cmdline = await fsp.readFile(`/proc/${pid}/cmdline`, "utf-8").catch(() => "")
    if (!cmdline) return
    if (!proxyArgvForOtherPort(cmdline.split("\0").filter(Boolean), keepPort)) return
    const signal = (sig: NodeJS.Signals) => {
      try {
        process.kill(-pid, sig)
      } catch {
        try {
          process.kill(pid, sig)
        } catch {
          /* already gone */
        }
      }
    }
    signal("SIGTERM")
    // Stored and unref'd: the SIGKILL is a fallback, not a reason to keep the
    // process alive; an untracked timer is also a ratchet finding.
    const force = setTimeout(() => signal("SIGKILL"), 3000)
    force.unref()
    await fsp.unlink(pidFile(name)).catch(() => {})
  }

  export async function stopOne(name: string): Promise<void> {
    const pf = pidFile(name)
    const pidStr = await fsp.readFile(pf, "utf-8").catch(() => "")
    if (!pidStr.trim()) return
    const pid = Number(pidStr.trim())
    if (!pid) return
    // The proxy is spawned detached, so its pid is a process-group leader and
    // the MCP child inherits the group. Killing only the proxy leaves the child
    // orphaned (measured: a 65 MB server survived every stop/start). Signal the
    // whole group, with a direct-pid fallback for platforms without groups.
    const signal = (sig: NodeJS.Signals) => {
      try {
        process.kill(-pid, sig)
      } catch {
        try { process.kill(pid, sig) } catch { /* already gone */ }
      }
    }
    signal("SIGTERM")
    setTimeout(() => signal("SIGKILL"), 3000)
    await fsp.unlink(pf).catch(() => {})
    await removePort(name)
  }

  export async function logs(name: string, lines?: number): Promise<string> {
    const lf = logFile(name)
    const content = await fsp.readFile(lf, "utf-8").catch(() => "")
    const all = content.split("\n").filter(Boolean)
    const n = lines ?? 20
    return all.slice(-n).join("\n")
  }
}

async function readPorts(): Promise<Record<string, number>> {
  try {
    return JSON.parse(await fsp.readFile(portMapFile(), "utf-8"))
  } catch {
    return {}
  }
}

async function removePort(name: string): Promise<void> {
  const ports = await readPorts()
  if (!(name in ports)) return
  delete ports[name]
  await fsp.writeFile(portMapFile(), JSON.stringify(ports, null, 2))
}

async function savePort(name: string, port: number): Promise<void> {
  const ports = await readPorts()
  ports[name] = port
  await fsp.writeFile(portMapFile(), JSON.stringify(ports, null, 2))
}
