import * as os from "node:os"
import * as path from "node:path"
import * as fsp from "node:fs/promises"
import * as fs from "node:fs"
import { spawn } from "node:child_process"
import * as net from "node:net"
import { fileURLToPath } from "node:url"
import * as Log from "@nocowboy/core/util/log"
import { Launcher } from "./launcher"
import { MemoryBudget } from "../budget"
import { BuildIdentity } from "../build-identity"

const log = Log.create({ service: "mcp.lifecycle" })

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
 * Sidecar recording which harness build started the proxy for `name`.
 *
 * A pid and its argv prove *a* process, not *which* build it runs: after an
 * upgrade the old proxy keeps executing the deleted inode and answers every
 * call with the old code (the 2026-11-09 incident). The sidecar is the only
 * evidence of the build that exists independently of the live process.
 */
function buildFile(name: string): string {
  return path.join(mcpDir(), `${name}.build`)
}

/** The build id recorded when the current proxy for `name` was started. */
export async function readBuild(name: string): Promise<string | undefined> {
  const text = await fsp.readFile(buildFile(name), "utf-8").catch(() => "")
  return text.trim() || undefined
}

/**
 * The script a launch command executes, when it executes one.
 *
 * The sidecar records the *harness* build, which says nothing about the MCP
 * server's own artifact: rebuilding `packages/nutausik/dist` changes the code
 * a live daemon runs while every recorded field stays equal. That is the
 * 2026-11-12 incident — a stale compiled DDL answered every NUTAUSIK tool with
 * `no such column: dedup_key` for eleven hours after the fix commit, because
 * no guard looked at the file the daemon actually executes.
 */
const SCRIPT_RUNTIMES = new Set(["node", "bun", "deno", "tsx", "ts-node"])

/** Split a launch command into tokens, honouring double quotes around paths. */
export function launchTokens(command: string): string[] {
  const tokens: string[] = []
  let token = ""
  let quoted = false
  for (const char of command) {
    if (char === '"') {
      quoted = !quoted
      continue
    }
    if (!quoted && /\s/.test(char)) {
      if (token) {
        tokens.push(token)
        token = ""
      }
      continue
    }
    token += char
  }
  if (token) tokens.push(token)
  return tokens
}

/** The server script a launch command runs (`node <script>`, `<script>`, ...). */
export function serverScript(command: string): string | undefined {
  const tokens = launchTokens(command).filter((token) => token && !token.startsWith("-"))
  const [first, second] = tokens
  if (!first) return undefined
  const isScript = (token: string) => /\.(?:[cm]?[jt]s)$/.test(token)
  if (SCRIPT_RUNTIMES.has(path.basename(first))) return second && isScript(second) ? second : undefined
  return isScript(first) ? first : undefined
}

/**
 * True when the artifact a daemon executes changed after the daemon started.
 *
 * `startedAtMs` is the sidecar's mtime — the moment the proxy was spawned, which
 * is when the child read its script. A newer script means the running daemon is
 * serving code that no longer exists on disk.
 */
export function artifactNewerThanStart(
  script: string | undefined,
  startedAtMs: number | undefined,
  /** Injected by tests; the default reads the real file. */
  mtimeMs?: (file: string) => number | undefined,
): boolean {
  if (!script || startedAtMs === undefined) return false
  let mtime: number | undefined
  if (mtimeMs) {
    mtime = mtimeMs(script)
  } else {
    try {
      mtime = fs.statSync(script).mtimeMs
    } catch {
      mtime = undefined
    }
  }
  return mtime !== undefined && mtime > startedAtMs
}

/**
 * What `startOne` should do with a running proxy started by `recorded`.
 *
 * The direction matters: replacing whenever the ids differ lets an older harness
 * kill a newer daemon (a downgrade) and lets two live builds replace each
 * other's daemon forever. A proxy is replaced only when it is provably older:
 *
 *   - no sidecar — the daemon predates this mechanism, so it was built before
 *     any build that writes one (provably older, one-time migration);
 *   - `older` — a release build with a lower version/earlier build time, or a
 *     source build whose commit is an ancestor of ours;
 *   - `newer` — keep it, never downgrade;
 *   - `unknown` — keep the running daemon and log it; an unprovable direction
 *     is not a reason to replace (that is the oscillation).
 */
type Replacement = "replace" | "keep" | "keep-unordered"

export function replacement(recorded: string | undefined, current = BuildIdentity.id()): Replacement {
  if (!recorded) return "replace"
  const order = BuildIdentity.order(recorded, current)
  if (order === "older") return "replace"
  return order === "unknown" ? "keep-unordered" : "keep"
}

/**
 * The single question `startOne` asks before reusing a daemon: restart or reuse?
 *
 * - no live process -> restart (a dead pid file proves nothing);
 * - live but no recorded build -> restart (the one-time migration: it predates
 *   the sidecar, so it is provably older than any build that writes one);
 * - live and provably older -> restart;
 * - live and newer / unorderable -> reuse (never downgrade, never oscillate).
 *
 * Named and pure so the reuse/restart contract is unit-tested without spawning.
 */
export function shouldRestart(input: {
  running: boolean
  recorded?: string
  current?: string
}): "restart" | "reuse" {
  if (!input.running) return "restart"
  return replacement(input.recorded, input.current) === "replace" ? "restart" : "reuse"
}

/** True while `pid` can still be signalled (a zombie is reaped by its parent). */
function pidAlive(pid: number | null): boolean {
  if (pid === null || !Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      clearTimeout(timer)
      resolve()
    }, ms)
  })
}

async function waitForGone(pid: number | null, timeoutMs: number): Promise<boolean> {
  if (!pidAlive(pid)) return true
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await sleep(50)
    if (!pidAlive(pid)) return true
  }
  return !pidAlive(pid)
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

  /**
   * Is the running daemon executing a script that changed under it?
   *
   * Callers that short-circuit on "the port answers" must ask this first: a
   * listening proxy proves a process, not the code it serves.
   */
  export async function artifactChanged(name: string, command: string): Promise<boolean> {
    const existing = await status(name)
    if (!existing.running) return false
    const startedAt = await fsp
      .stat(buildFile(name))
      .then((stat) => stat.mtimeMs)
      .catch(() => undefined)
    return artifactNewerThanStart(serverScript(command), startedAt)
  }

  export async function startOne(name: string, command: string, port: number): Promise<McpProcessInfo> {
    const existing = await status(name)
    // A live pid is not a current daemon. When the recorded build is provably
    // older, the proxy survived an upgrade and is serving stale code: replace
    // it here, before returning "running", so no caller has to know about the
    // stale inode and no human has to run `mcp stop`. A newer or unorderable
    // build is kept — replacing it would downgrade a daemon (and two live
    // builds would fight over one port).
    const recorded = existing.running ? await readBuild(name) : undefined
    const current = BuildIdentity.id()
    const artifactStale = existing.running ? await artifactChanged(name, command) : false
    if (shouldRestart({ running: existing.running, recorded, current }) === "reuse" && !artifactStale) {
      const decision = replacement(recorded, current)
      if (decision === "keep-unordered") {
        log.warn("keeping a running MCP daemon whose build cannot be ordered", {
          name,
          runningBuild: recorded ?? "",
          currentBuild: current,
        })
      } else if (recorded && recorded !== current) {
        // Never downgrade: this caller is older than the daemon it found.
        log.info("keeping a newer MCP daemon", { name, runningBuild: recorded, currentBuild: current })
      }
      return existing
    }
    if (existing.running) {
      // The reason for the restart is recorded: a stale daemon answering with
      // old code is the incident this guard exists to end, and the log is how
      // the next diagnosis sees that it fired.
      log.info("replacing a stale MCP daemon", {
        name,
        runningBuild: recorded ?? "",
        currentBuild: current,
        reason: artifactStale ? "server-artifact-changed" : "build-contract",
      })
    }
    const stale = existing.running

    const prior = starting.get(name)
    if (prior) return prior

    const task = (async () => {
      if (stale) {
        // Stateless HTTP on a preserved port: the old proxy only has to be gone
        // before the new one binds. Waiting for its pid (not for a control
        // channel) keeps a back-to-back restart from racing the old listener.
        await stopOne(name)
        await waitForGone(existing.pid, 5_000)
      }
      const info = await doStart(name, command, port)
      // A replacement is proven only when the NEW process answers on the port:
      // silently returning "running" is what let a stale daemon look healthy.
      if (stale && !(await waitForPort(info.port))) {
        throw new Error(
          `MCP server "${name}" was replaced (its recorded build was stale), but the new proxy did not accept connections on port ${info.port}.`,
        )
      }
      return info
    })()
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
    await fsp.writeFile(buildFile(name), BuildIdentity.id())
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
    await fsp.unlink(buildFile(name)).catch(() => {})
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
