import path from "path"
import { existsSync } from "fs"
import { spawn } from "child_process"
import { createServer } from "net"
import { open, readFile, readdir, rm, mkdir, stat as statFile } from "fs/promises"
import z from "zod"
import { Global } from "@nocowboy/core/global"
import { Flock } from "@nocowboy/core/util/flock"
import { InstallationVersion } from "@nocowboy/core/installation/version"
import * as Log from "@nocowboy/core/util/log"
import { BuildIdentity } from "@/nocowboy/build-identity" // nocowboy_change - build identity handshake
import { Filesystem } from "@/util/filesystem"
import { Process } from "@/util/process"

export namespace Daemon {
  const username = "nocowboy"
  const lock = "nocowboy-daemon"
  const logger = Log.create({ service: "daemon" })
  /** Daemons identify themselves in their environment (launch() below). */
  const IDENTITY = "KILOCODE_FEATURE=daemon"
  /** SIGTERM grace before SIGKILL; real death is awaited after both. */
  const TERM_GRACE_MS = 5_000
  const KILL_GRACE_MS = 2_000
  /** Health retries: one slow probe is not proof that a live process is dead. */
  const HEALTH_ATTEMPTS = 3
  const HEALTH_TIMEOUT_MS = 2_000
  const HEALTH_RETRY_MS = 300
  export const PortRange = { start: 4097, end: 4116 } as const

  export const Network = z.object({
    hostname: z.string(),
    port: z.number().int().nonnegative(),
    mdns: z.boolean(),
    mdnsDomain: z.string(),
    cors: z.array(z.string()).transform((items) => [...new Set(items)].sort()),
  })
  export type Network = z.infer<typeof Network>
  export type NetworkOption = keyof Network

  export const State = z.object({
    pid: z.number().int().positive(),
    hostname: z.string(),
    port: z.number().int().positive(),
    url: z.string(),
    username: z.string(),
    password: z.string(),
    token: z.string(),
    version: z.string(),
    startedAt: z.string(),
    log: z.string(),
    /** Working directory the daemon was started from; a daemon is scoped to one project root. */
    cwd: z.string().optional(),
    options: Network.optional(),
  })
  export type State = z.infer<typeof State>

  export const Status = z.object({
    running: z.boolean(),
    stale: z.boolean(),
    state: State.optional(),
    health: z
      .object({
        healthy: z.boolean(),
        version: z.string(),
        // nocowboy_change - the version alone cannot distinguish two builds of
        // the same release (incident 2026-11-04).
        buildId: z.string().optional(),
        buildTime: z.string().optional(),
        executableReplaced: z.boolean().optional(),
      })
      .optional(),
    reason: z.string().optional(),
    file: z.string(),
  })
  export type Status = z.infer<typeof Status>

  export type Options = Network & {
    command?: string[]
    env?: NodeJS.ProcessEnv
    timeout?: number
    /** Working directory to launch the daemon's server in (defaults to the package root/home). */
    cwd?: string
  }

  export type Start = Status & {
    started: boolean
    reused: boolean
  }

  export type Ensure = {
    result: Start
    restarted: boolean
  }

  export type Stop = Status & {
    stopped: boolean
  }

  function root() {
    return process.env.NOCOWBOY_TEST_DAEMON_STATE_DIR ?? Global.Path.state
  }

  function logs() {
    return process.env.NOCOWBOY_TEST_DAEMON_LOG_DIR ?? Global.Path.log
  }

  export function file() {
    return path.join(root(), "daemon.json")
  }

  export function log() {
    return path.join(logs(), "daemon.log")
  }

  function auth(password: string) {
    return Buffer.from(`${username}:${password}`).toString("base64")
  }

  function host(input: string) {
    if (input === "0.0.0.0") return "127.0.0.1"
    return input
  }

  export async function read() {
    const data = await Filesystem.readJson(file()).catch((err) => {
      if (code(err) === "ENOENT") return undefined
      throw err
    })
    if (!data) return undefined
    return State.parse(data)
  }

  async function write(input: State) {
    await Filesystem.writeJson(file(), input, 0o600)
  }

  async function clear() {
    await rm(file(), { force: true })
  }

  /**
   * Per-daemon registry. `daemon.json` records only the ONE daemon the current
   * launch reuses; every other daemon spawned before it was invisible and
   * therefore unkillable (the 2026-11-04 leak). One file per pid is additive:
   * deleting the directory resets the registry, and the legacy path still works.
   */
  export const RegistryEntry = z.object({
    pid: z.number().int().positive(),
    port: z.number().int().nonnegative(),
    startedAt: z.string(),
    cwd: z.string().optional(),
    buildId: z.string().optional(),
    /** Open client event streams reported by the daemon itself. */
    clients: z.number().int().nonnegative().optional(),
    /** Last registry update, for cheap staleness diagnostics. */
    updatedAt: z.string().optional(),
  })
  export type RegistryEntry = z.infer<typeof RegistryEntry>

  export function registryDir() {
    return path.join(root(), "daemons")
  }

  export function registryFile(pid: number) {
    return path.join(registryDir(), `${pid}.json`)
  }

  /** Record a daemon that is alive now (called by the daemon on startup). */
  export async function register(input: {
    pid: number
    port: number
    cwd?: string
    clients?: number
    buildId?: string
  }): Promise<RegistryEntry> {
    const previous = await Filesystem.readJson(registryFile(input.pid)).catch(() => undefined)
    const parsed = RegistryEntry.safeParse(previous)
    const now = new Date().toISOString()
    const previousEntry = parsed.success ? parsed.data : undefined
    const entry: RegistryEntry = {
      pid: input.pid,
      port: input.port,
      startedAt: previousEntry?.startedAt ?? now,
      cwd: input.cwd ?? previousEntry?.cwd ?? process.cwd(),
      buildId: input.buildId ?? previousEntry?.buildId ?? BuildIdentity.id(),
      clients: input.clients ?? previousEntry?.clients ?? 0,
      updatedAt: now,
    }
    await Filesystem.writeJson(registryFile(input.pid), entry, 0o600)
    return entry
  }

  /** Update only the fields a running daemon can observe (client presence). */
  export async function touch(pid: number, patch: Partial<Pick<RegistryEntry, "clients" | "port">>) {
    const current = await Filesystem.readJson(registryFile(pid)).catch(() => undefined)
    const parsed = RegistryEntry.safeParse(current)
    if (!parsed.success) return
    await Filesystem.writeJson(
      registryFile(pid),
      { ...parsed.data, ...patch, updatedAt: new Date().toISOString() },
      0o600,
    )
  }

  export async function unregister(pid: number) {
    await rm(registryFile(pid), { force: true })
  }

  /** Parse every registry file, deleting entries that are malformed or renamed. */
  export async function registry(): Promise<RegistryEntry[]> {
    const names = await readdir(registryDir()).catch((err) => {
      if (code(err) === "ENOENT") return [] as string[]
      throw err
    })
    const entries: RegistryEntry[] = []
    for (const name of names) {
      if (!name.endsWith(".json")) continue
      const file = path.join(registryDir(), name)
      const parsed = RegistryEntry.safeParse(await Filesystem.readJson(file).catch(() => undefined))
      if (!parsed.success || `${parsed.data.pid}.json` !== name) {
        await rm(file, { force: true })
        continue
      }
      entries.push(parsed.data)
    }
    return entries
  }

  /**
   * Linux-only identity scan: a daemon is any process of this user whose
   * environment carries `KILOCODE_FEATURE=daemon` (set by `launch`). Other
   * platforms have no /proc and fall back to the registry files alone.
   */
  export async function scanProcDaemons(procRoot = "/proc"): Promise<number[]> {
    if (process.platform !== "linux") return []
    const names = await readdir(procRoot).catch(() => [] as string[])
    const uid = typeof process.getuid === "function" ? process.getuid() : undefined
    const pids: number[] = []
    for (const name of names) {
      if (!/^\d+$/.test(name)) continue
      const pid = Number(name)
      if (pid === process.pid) continue
      const dir = path.join(procRoot, name)
      if (uid !== undefined) {
        const info = await statFile(dir).catch(() => undefined)
        // Never signal a process owned by another user.
        if (!info || info.uid !== uid) continue
      }
      const environ = await readFile(path.join(dir, "environ")).catch(() => undefined)
      if (!environ) continue
      if (environ.toString("utf8").split("\0").includes(IDENTITY)) pids.push(pid)
    }
    return pids
  }

  export type SweepOptions = {
    /** Pids to keep alive regardless of client count (e.g. the reuse target). */
    protect?: number[]
    /** Env-marked daemon pids; defaults to /proc scan (disabled under test state). */
    scan?: () => Promise<number[]>
    alive?: (pid: number) => boolean
    kill?: (pid: number) => Promise<boolean>
    entries?: RegistryEntry[]
  }

  export type SweepResult = {
    killed: number[]
    preserved: number[]
    /** Registry files dropped because the process was already gone or invalid. */
    removed: number[]
    /** Daemons we could not kill; they stay tracked for the next sweep. */
    failed: number[]
  }

  /**
   * Bound the daemon population: kill every daemon that is not protected and
   * has no connected client, and drop registry files whose pid is dead.
   */
  export async function sweep(options: SweepOptions = {}): Promise<SweepResult> {
    const checkAlive = options.alive ?? alive
    const kill = options.kill ?? ((pid: number) => terminate(pid, false))
    const protect = new Set(options.protect ?? [])
    protect.add(process.pid)
    const entries = options.entries ?? (await registry())
    const scanned = options.scan
      ? await options.scan()
      : process.env.NOCOWBOY_TEST_DAEMON_STATE_DIR
        ? // Tests must never signal daemons outside their isolated registry.
          []
        : await scanProcDaemons()
    const result: SweepResult = { killed: [], preserved: [], removed: [], failed: [] }
    const known = new Set<number>()
    // Kill in parallel: a series of 5 s SIGTERM graces is how a sweep takes
    // minutes on a machine that is already thrashing.
    const jobs: Promise<void>[] = []
    const stop = (pid: number, drop: boolean) =>
      jobs.push(
        kill(pid).then(async (ok) => {
          if (!ok) {
            result.failed.push(pid)
            return
          }
          result.killed.push(pid)
          if (drop) await rm(registryFile(pid), { force: true })
        }),
      )
    for (const entry of entries) {
      known.add(entry.pid)
      if (!checkAlive(entry.pid)) {
        await rm(registryFile(entry.pid), { force: true })
        result.removed.push(entry.pid)
        continue
      }
      if (protect.has(entry.pid) || (entry.clients ?? 0) > 0) {
        result.preserved.push(entry.pid)
        continue
      }
      stop(entry.pid, true)
    }
    for (const pid of new Set(scanned)) {
      if (known.has(pid) || protect.has(pid) || !checkAlive(pid)) continue
      stop(pid, false)
    }
    await Promise.all(jobs)
    if (result.killed.length > 0 || result.failed.length > 0) {
      if (result.failed.length > 0) logger.error("failed to stop some daemons", result)
      else logger.info("swept untracked daemons", result)
    }
    return result
  }

  function code(err: unknown) {
    if (!err || typeof err !== "object" || !("code" in err)) return undefined
    const value = err.code
    if (typeof value !== "string") return undefined
    return value
  }

  function alive(pid: number) {
    try {
      process.kill(pid, 0)
      return true
    } catch (err) {
      if (code(err) === "EPERM") return true
      return false
    }
  }

  async function healthOnce(input: State, timeoutMs: number) {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), timeoutMs)
    try {
      const res = await fetch(`${input.url}/global/health`, {
        signal: ctl.signal,
        headers: {
          authorization: `Basic ${input.token}`,
        },
      })
      if (!res.ok) {
        // Drain the body so the connection can be reused by the retry.
        await res.body?.cancel().catch(() => undefined)
        return undefined
      }
      return z
        .object({
          healthy: z.boolean(),
          version: z.string(),
          buildId: z.string().optional(),
          buildTime: z.string().optional(),
          executableReplaced: z.boolean().optional(),
        })
        .parse(await res.json())
    } catch {
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  export type HealthOptions = {
    /** Total probes before a live process is called unhealthy (default 3). */
    attempts?: number
    /** Per-probe request timeout (default 2s). */
    timeoutMs?: number
    /** Delay between probes (default 300ms). */
    retryMs?: number
    /** Process liveness probe (test hook). */
    alive?: (pid: number) => boolean
  }

  /**
   * A single 2 s timeout is not proof that a live daemon is dead — under IO
   * thrash (the 2026-11-04 incident) the process answers a moment later and the
   * next launch would otherwise kill and duplicate it. Retry a few times, and
   * stop immediately once the pid itself is gone.
   */
  async function health(input: State, options: HealthOptions = {}) {
    const attempts = Math.max(1, options.attempts ?? HEALTH_ATTEMPTS)
    const timeoutMs = options.timeoutMs ?? HEALTH_TIMEOUT_MS
    const retryMs = options.retryMs ?? HEALTH_RETRY_MS
    const checkAlive = options.alive ?? alive
    for (let attempt = 0; attempt < attempts; attempt++) {
      const probe = await healthOnce(input, timeoutMs)
      if (probe) return probe
      if (!checkAlive(input.pid)) return undefined
      if (attempt < attempts - 1) await sleep(retryMs)
    }
    return undefined
  }

  export async function status(options: HealthOptions = {}): Promise<Status> {
    const state = await read().catch((err) => {
      if (err instanceof z.ZodError || err instanceof SyntaxError) return undefined
      throw err
    })
    if (!state) return { running: false, stale: false, file: file(), reason: "not running" }
    if (!alive(state.pid)) return { running: false, stale: true, state, file: file(), reason: "process is not running" }
    const probe = await health(state, options)
    if (!probe) {
      // The process may have exited while we were retrying.
      if (!alive(state.pid)) {
        return { running: false, stale: true, state, file: file(), reason: "process is not running" }
      }
      const attempts = Math.max(1, options.attempts ?? HEALTH_ATTEMPTS)
      return {
        running: false,
        stale: true,
        state,
        file: file(),
        reason: attempts > 1 ? `health check failed after ${attempts} attempts` : "health check failed",
      }
    }
    if (probe.version !== InstallationVersion) {
      return { running: false, stale: true, state, health: probe, file: file(), reason: "version mismatch" }
    }
    // nocowboy_change - a daemon whose binary was replaced on disk is executing
    // a deleted inode. It answers health, so the old version check passed, but
    // its state machine no longer matches the code on disk. Report it stale so
    // the next attach restarts it instead of mutating the roadmap.
    if (probe.executableReplaced) {
      return {
        running: false,
        stale: true,
        state,
        health: probe,
        file: file(),
        reason: "the daemon executable was replaced on disk; restart required",
      }
    }
    const observed = BuildIdentity.mismatch(probe, BuildIdentity.id())
    if (observed.mismatch) {
      return { running: false, stale: true, state, health: probe, file: file(), reason: observed.reason ?? "build mismatch" }
    }
    return { running: true, stale: false, state, health: probe, file: file() }
  }

  export function matches(state: State, input: Options, explicit: readonly NetworkOption[]) {
    const options = Network.parse(input)
    return explicit.every((name) => {
      if (name === "hostname") return state.hostname === options.hostname
      if (name === "port") return options.port === 0 || state.port === options.port
      if (name === "mdns" && state.hostname !== options.hostname) return false
      if (!state.options) return false
      if (name === "cors") return state.options.cors.join("\n") === options.cors.join("\n")
      return state.options[name] === options[name]
    })
  }

  async function run(input: Options, explicit: readonly NetworkOption[] = [], force = false): Promise<Ensure> {
    return await Flock.withLock(
      lock,
      async () => {
        const current = await status()
        const restarted = current.running && !!current.state && (force || !matches(current.state, input, explicit))
        if (current.running && !restarted) {
          return { result: { ...current, started: false, reused: true }, restarted: false }
        }
        if (current.state && (current.stale || restarted)) {
          const pid = current.state.pid
          // Do not overwrite the only record of a live daemon that we failed to
          // stop: that is exactly how the untracked orphans of 2026-11-04 were
          // created. `terminate` already escalates SIGTERM → SIGKILL and waits.
          const dead = await terminate(pid, current.stale)
          if (!dead) {
            logger.error("old daemon survived SIGKILL; refusing to spawn a second daemon", {
              pid,
              url: current.state.url,
            })
            throw new Error(`Daemon ${pid} did not exit after SIGKILL; refusing to start a second daemon`)
          }
        }
        // Every earlier daemon that is not the reuse target and has no client
        // is an orphan. Sweep before launching so the population stays bounded.
        await sweep()
        await clear()
        const password = "nocowboy"
        const token = auth(password)
        const out = log()
        await mkdir(path.dirname(out), { recursive: true })
        await Filesystem.write(out, "", 0o600)
        const ready = await launch({ ...input, port: await port(input) }, password, out)
        const state = {
          pid: ready.pid,
          hostname: ready.hostname,
          port: ready.port,
          url: `http://${host(ready.hostname)}:${ready.port}`,
          username,
          password,
          token,
          version: InstallationVersion,
          startedAt: new Date().toISOString(),
          log: out,
          cwd: input.cwd,
          options: Network.parse(input),
        }
        await write(state)
        const next = await status()
        return { result: { ...next, started: true, reused: false, state }, restarted }
      },
      { dir: path.join(root(), "locks"), timeoutMs: 15_000, staleMs: 30_000 },
    )
  }

  export async function start(input: Options): Promise<Start> {
    return (await run(input)).result
  }

  export async function ensure(input: Options, explicit: readonly NetworkOption[]): Promise<Ensure> {
    return await run(input, explicit)
  }

  export async function stop(): Promise<Stop> {
    return await Flock.withLock(
      lock,
      async () => {
        const current = await status()
        if (!current.state) return { ...current, stopped: false }
        if (alive(current.state.pid)) {
          const dead = await terminate(current.state.pid, false)
          if (!dead) {
            // Keep the state file: erasing the only record of a live daemon is
            // how an untracked orphan is born.
            logger.error("daemon survived SIGKILL; keeping its state file", { pid: current.state.pid })
            return { ...current, stopped: false }
          }
        }
        await unregister(current.state.pid)
        await clear()
        return { ...current, running: false, stale: false, stopped: true }
      },
      { dir: path.join(root(), "locks"), timeoutMs: 15_000, staleMs: 30_000 },
    )
  }

  export async function restart(input: Options): Promise<Start> {
    return (await run(input, [], true)).result
  }

  export function command(
    input?: string[],
    proc = { argv: process.argv, execArgv: process.execArgv, execPath: process.execPath },
  ) {
    if (input?.length) return input
    const script = proc.argv[1]
    const bundled = script?.startsWith("/$bunfs/") || (script ? /^[A-Za-z]:[\\/]~BUN[\\/]/.test(script) : false)
    if (script && !bundled && /\.(ts|js|mjs|cjs)$/.test(script)) return [proc.execPath, ...clean(proc.execArgv), script]
    return [proc.execPath]
  }

  export function clean(input: string[]) {
    return input.filter((arg, index) => {
      if (arg === "--cwd") return false
      if (input[index - 1] === "--cwd") return false
      if (arg.startsWith("--cwd=")) return false
      return true
    })
  }

  function args(input: Options) {
    return [
      "serve",
      "--hostname",
      input.hostname,
      "--port",
      String(input.port),
      ...(input.mdns ? ["--mdns"] : []),
      ...(input.mdnsDomain ? ["--mdns-domain", input.mdnsDomain] : []),
      ...(input.cors ?? []).flatMap((item) => ["--cors", item]),
    ]
  }

  async function port(input: Options) {
    if (input.port !== 0) return input.port
    if (input.env?.KILO_TEST_DAEMON_EPHEMERAL_PORT) return 0
    const ports = Array.from({ length: PortRange.end - PortRange.start + 1 }, (_, index) => PortRange.start + index)
    const free = await Promise.any(
      ports.map((item) =>
        available(input.hostname, item).then((value) => {
          if (value) return item
          throw new Error(`port ${item} unavailable`)
        }),
      ),
    ).catch(() => undefined)
    if (!free) throw new Error(`No available daemon ports in ${PortRange.start}-${PortRange.end}`)
    return free
  }

  async function available(hostname: string, port: number) {
    return await new Promise<boolean>((resolve) => {
      const server = createServer()
      server.once("error", () => resolve(false))
      server.listen(port, hostname, () => server.close(() => resolve(true)))
    })
  }

  async function launch(input: Options, password: string, out: string) {
    const cmd = command(input.command)
    const stdout = await open(out, "a")
    const stderr = await open(out, "a")
    try {
      const child = spawn(cmd[0], [...cmd.slice(1), ...args(input)], {
        cwd: input.cwd ?? cwd(cmd),
        detached: true,
        env: {
          ...process.env,
          ...input.env,
          NOCOWBOY_SERVER_USERNAME: username,
          NOCOWBOY_SERVER_PASSWORD: password,
          KILOCODE_FEATURE: "daemon",
        },
        stdio: ["ignore", stdout.fd, stderr.fd],
        windowsHide: process.platform === "win32",
      })
      const failure = new Promise<never>((_, reject) => child.once("error", reject))
      child.unref()
      return await Promise.race([wait(out, child.pid, input.timeout ?? 10_000), failure]).catch(async (err) => {
        if (child.pid && alive(child.pid)) await terminate(child.pid, true)
        throw err
      })
    } finally {
      await Promise.all([stdout.close(), stderr.close()])
    }
  }

  function cwd(cmd: string[]) {
    const script = cmd.find((arg) => /\.(ts|js|mjs|cjs)$/.test(arg))
    if (!script) return Global.Path.home
    return packageRoot(path.dirname(script)) ?? Global.Path.home
  }

  function packageRoot(dir: string): string | undefined {
    if (existsSync(path.join(dir, "package.json"))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) return undefined
    return packageRoot(parent)
  }

  async function wait(out: string, pid: number | undefined, timeout: number) {
    if (!pid) throw new Error("Daemon process did not provide a pid")
    const started = Date.now()
    while (true) {
      const match = await line(out)
      if (match) return { pid, hostname: match.hostname, port: match.port }
      if (!alive(pid)) throw new Error(`Daemon exited before listening. Log: ${out}`)
      if (Date.now() - started > timeout) throw new Error(`Timed out waiting for daemon. Log: ${out}`)
      await sleep(100)
    }
  }

  async function line(out: string) {
    const text = await readFile(out, "utf8").catch((err) => {
      if (code(err) === "ENOENT") return ""
      throw err
    })
    const match = text.match(/nocowboy server listening on http:\/\/([^:\s]+):(\d+)/)
    if (!match) return undefined
    return { hostname: match[1], port: Number(match[2]) }
  }

  function sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }

  export type TerminateDeps = {
    alive: (pid: number) => boolean
    signal: (pid: number, signal: NodeJS.Signals) => void
    sleep: (ms: number) => Promise<unknown>
    now: () => number
  }

  export type TerminateOptions = {
    /** How long to wait after SIGTERM before escalating to SIGKILL. */
    graceMs?: number
    /** How long to wait for death after SIGKILL. */
    killMs?: number
    deps?: Partial<TerminateDeps>
  }

  function resolveDeps(input?: Partial<TerminateDeps>): TerminateDeps {
    return {
      alive: input?.alive ?? alive,
      signal: input?.signal ?? signalPid,
      sleep: input?.sleep ?? sleep,
      now: input?.now ?? Date.now,
    }
  }

  /** Signal the process group first (the daemon is spawned detached), then the pid. */
  function signalPid(pid: number, sig: NodeJS.Signals) {
    try {
      process.kill(-pid, sig)
      return
    } catch (err) {
      if (code(err) !== "ESRCH") {
        process.kill(pid, sig)
        return
      }
    }
    try {
      process.kill(pid, sig)
    } catch (err) {
      if (code(err) !== "ESRCH") throw err
    }
  }

  /**
   * Stop `pid` and wait until the OS says it is gone. Returns true only when the
   * process is confirmed dead: a daemon that survives SIGTERM gets SIGKILL
   * after the grace period, and even SIGKILL is followed by a real poll. The
   * caller must not spawn a replacement while this returns false.
   */
  export async function terminate(pid: number, force: boolean, options: TerminateOptions = {}): Promise<boolean> {
    // A daemon state file pointing at this very process is corruption: never
    // signal ourselves, and report it as "not dead" so the caller refuses to spawn.
    if (pid === process.pid) return false
    const deps = resolveDeps(options.deps)
    const grace = options.graceMs ?? TERM_GRACE_MS
    const kill = options.killMs ?? KILL_GRACE_MS
    if (!deps.alive(pid)) return true
    if (process.platform === "win32") {
      await Process.run(["taskkill", "/pid", String(pid), "/T", force ? "/F" : ""].filter(Boolean), { nothrow: true })
      if (await waitDead(pid, force ? kill : grace, deps)) return true
      if (force) return false
      await Process.run(["taskkill", "/pid", String(pid), "/T", "/F"], { nothrow: true })
      return await waitDead(pid, kill, deps)
    }
    if (force) {
      deps.signal(pid, "SIGKILL")
      return await waitDead(pid, kill, deps)
    }
    deps.signal(pid, "SIGTERM")
    if (await waitDead(pid, grace, deps)) return true
    logger.warn("daemon ignored SIGTERM; escalating to SIGKILL", { pid, graceMs: grace })
    deps.signal(pid, "SIGKILL")
    return await waitDead(pid, kill, deps)
  }

  /** Poll until `pid` disappears. Returns true when it is gone, false on timeout. */
  export async function waitDead(pid: number, timeout: number, input?: Partial<TerminateDeps>): Promise<boolean> {
    const deps = resolveDeps(input)
    const started = deps.now()
    while (true) {
      if (!deps.alive(pid)) return true
      if (deps.now() - started > timeout) return false
      await deps.sleep(100)
    }
  }
}
