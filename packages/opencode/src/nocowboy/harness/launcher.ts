/**
 * Memory-capped launcher for the harness process.
 *
 * Containment plus graceful degradation:
 *
 *   L1 (per-scope isolation) — the command runs inside its own user scope with
 *      a `memory.high` share of the pool. There is deliberately no `memory.max`
 *      anywhere: a hard cap is an OOM killer for its cgroup, and a killed
 *      instance is the failure this design exists to prevent. Over-budget work
 *      is throttled and reclaims into swap; it does not stop.
 *   L2 (event-driven supervision) — a PSI watcher inside the scope blocks in
 *      `poll()` (no timer) and sends SIGUSR1 at 95% of the share (relief). It
 *      never signals a stop. The supervisor restarts the product once on a
 *      crash, never on a signal.
 *   L3 (root guard) — `terminal-oom-protection` exempts the terminal, the
 *      compositor and every NoCowboy process from kernel OOM with
 *      `oom_score_adj=-1000`. Without it, the product child is the fallback
 *      victim and the session restarts.
 *
 * The resume contract: the TUI records the session it owns in
 * `~/.local/state/nocowboy/last-session` and flushes it from its SIGTERM
 * handler. The supervisor prefers `--session <that id>`; `--continue` is the
 * fallback, and it is what made two tabs reattach to the same session, so it is
 * only used when no id was recorded.
 *
 * The supervisor and the launcher are one file: the scope re-invokes this same
 * entry with `SUPERVISOR_ARG` as its first argument, so systemd never has to
 * expand a variable inside an argv string, and a shell started by the contained
 * command cannot inherit the marker.
 *
 * The token alone is deliberately not trusted: it is ordinary user input, so
 * `harness __harness_supervisor__ <cmd>` would otherwise run <cmd> outside the
 * scope with no cap at all. Supervisor mode therefore also requires proof from
 * the kernel that this process really is inside `harness.slice` — a fact the
 * invocation cannot forge.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { parseAnon } from "../memory-stat"
import { WATCH_MARKER, watchMain } from "./memory-watch" // nocowboy_change - PSI event watcher
import { trace } from "./trace" // nocowboy_change - HARNESS_TRACE diagnostics
import { registerOwnTerminal } from "./terminal" // nocowboy_change - terminal-oom-protection
import { Global } from "@nocowboy/core/global"
import { BuildIdentity } from "../build-identity"
import { ensureSlicePool, liveScopes, memoryPlan, poolLine, rebalanceMemory } from "./share"

/**
 * Pool floor, and the fraction of physical RAM the harness may claim.
 *
 * The old constant was 18 GiB — a number that only makes sense on a 32 GiB
 * laptop. On an 8 GiB machine an 18 GiB slice is larger than RAM and every
 * calculation built on it is fiction. The pool is now derived from the machine:
 * 40 percent of physical memory, leaving the other 60 percent to the OS, the terminal and
 * the compositor, with a 2 GiB floor for tiny boxes and an explicit env
 * override for anything unusual.
 */
export const MIN_POOL_BYTES = 2 * 1024 * 1024 * 1024
export const POOL_FRACTION = 0.4
export const SLICE_MEMORY_ENV = "HARNESS_SLICE_MEMORY_MAX"

/** `POOL_FRACTION` of RAM, clamped to the floor. `total` is injectable for tests. */
export function defaultPoolBytes(total = os.totalmem()): number {
  if (!Number.isFinite(total) || total <= 0) return MIN_POOL_BYTES
  // The pool is a share of the machine, not all of it: the terminal, the GUI
  // session and the kernel keep the rest.
  return Math.max(MIN_POOL_BYTES, Math.floor(total * POOL_FRACTION))
}
export const SCOPE_SLICE = "harness.slice"

/** Pool size: explicit override, else 40 percent of physical RAM. */
export function sliceMemoryBytes(env: NodeJS.ProcessEnv = process.env, total = os.totalmem()): number {
  const raw = env[SLICE_MEMORY_ENV]
  const parsed = raw === undefined ? Number.NaN : Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultPoolBytes(total)
}

/** Root of the harness slice on this machine, when cgroup v2 is mounted. */
export function sliceDir(cgroup = readSelfCgroup()): string | undefined {
  if (!cgroup) return undefined
  const scope = scopeDir(cgroup)
  if (!scope) return undefined
  const index = scope.lastIndexOf(`/${SCOPE_SLICE}/`)
  if (index < 0) return undefined
  return scope.slice(0, index + SCOPE_SLICE.length + 1)
}

/** The scope this process lives in, when cgroup v2 reports one. */
export function selfScopeDir(cgroup = readSelfCgroup()): string | undefined {
  if (!cgroup) return undefined
  return scopeDir(cgroup)
}

function readSelfCgroup(): string | undefined {
  try {
    return fs.readFileSync("/proc/self/cgroup", "utf8")
  } catch {
    return undefined
  }
}

export {
  ensureSlicePool,
  hasSupervisor,
  liveScopes,
  memoryPlan,
  poolLine,
  rebalanceMemory,
  SUPERVISOR_MARKER,
  type MemoryPlan,
} from "./share"

/**
 * The supervisor does not observe memory (ADR-013).
 *
 * It used to poll the scope's `memory.stat` and SIGTERM the child at 85% of the
 * cap, which killed healthy instances mid-tool and rebuilt their context at the
 * user's expense. The policy is now: the process keeps itself inside the budget
 * at the checkpoint that is about to allocate (memory admission), the PSI
 * watcher (L2) asks for a graceful stop, and the root guard (L3) keeps the
 * terminal and NoCowboy out of the kernel's OOM selection. Observing nothing
 * here also removes one polling loop from a process that already has enough
 * timers.
 */

/**
 * Explicit re-entry marker for the supervisor.
 *
 * The supervisor is the same file re-invoked inside the scope. Keying that on an
 * environment variable alone is wrong: every shell started by the command inside
 * the scope inherits it, so `harness <cmd>` typed in a running harness would
 * believe it is the supervisor and skip the scope (measured 2026-11-10). An argv
 * marker belongs to exactly one invocation.
 */
export const SUPERVISOR_ARG = "__harness_supervisor__"
/** One crash retry: enough for a transient fault, not a restart loop (ADR-017). */
const CRASH_RESTART_LIMIT = 1
const CRASH_RESTART_DELAY_MS = 2_000
export const LAST_SESSION_ENV = "NOCOWBOY_LAST_SESSION_FILE"

/** Where the TUI records the session this instance owns. */
export function lastSessionFile(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env[LAST_SESSION_ENV]
  if (explicit) return explicit
  const state = env.XDG_STATE_HOME ?? path.join(os.homedir(), ".local", "state")
  return path.join(state, "nocowboy", "last-session")
}

/**
 * Session arguments for a crash restart. A partial write (empty first line)
 * must not be handed to the CLI as a session id.
 */
export function resumeArgs(file: string): string[] {
  let raw: string
  try {
    raw = fs.readFileSync(file, "utf8")
  } catch {
    return ["--continue"]
  }
  const first = (raw.split("\n")[0] ?? "").replace(/[\r\n\s]/g, "")
  return first.length > 0 ? ["--session", first] : ["--continue"]
}
/** Parses `/proc/self/cgroup` into the cgroup v2 mount path. */
export function scopeDir(cgroup: string): string | undefined {
  for (const line of cgroup.split("\n")) {
    const fields = line.split(":")
    if (fields.length < 3 || fields[0] !== "0") continue
    const rest = fields.slice(2).join(":").trim()
    if (rest.length === 0) continue
    return `/sys/fs/cgroup${rest}`
  }
  return undefined
}

/** Anonymous bytes of the scope, or undefined when the reading is unavailable. */
export function anonBytes(scope: string | undefined): number | undefined {
  if (!scope) return undefined
  try {
    return parseAnon(fs.readFileSync(path.join(scope, "memory.stat"), "utf8"))
  } catch {
    return undefined
  }
}

/** This process's cgroup lines, or undefined when procfs is unavailable. */
export function selfCgroup(): string | undefined {
  try {
    return fs.readFileSync("/proc/self/cgroup", "utf8")
  } catch {
    return undefined
  }
}

/**
 * True when the kernel says this process lives inside `harness.slice`.
 *
 * The check reads every hierarchy, not just the v2 `0::` line: on a cgroup v1
 * host the membership is reported under `memory:`/`pids:`, and the answer is the
 * same. An unreadable cgroup reads as "not inside", which is the safe side: the
 * launcher then behaves as a normal invocation and still enters a scope.
 */
export function insideHarnessScope(cgroup: string | undefined): boolean {
  if (cgroup === undefined) return false
  const marker = `/${SCOPE_SLICE}/`
  return cgroup.split("\n").some((line) => {
    const fields = line.split(":")
    if (fields.length < 3) return false
    return fields.slice(2).join(":").includes(marker)
  })
}

/**
 * What this invocation is: the supervisor of an existing scope, a fresh scope
 * entry, or a refused attempt to claim the internal token from outside.
 */
export type SupervisorEntry = "supervisor" | "scope" | "refused"

export function supervisorEntry(args: readonly string[], cgroup: string | undefined): SupervisorEntry {
  if (args[0] !== SUPERVISOR_ARG) return "scope"
  return insideHarnessScope(cgroup) ? "supervisor" : "refused"
}

/**
 * User arguments for any entry shape.
 *
 * `bun script.ts a b` gives `[bun, script, a, b]`; a compiled binary gives
 * `[binary, a, b]`. Both must yield `[a, b]`, otherwise the launcher would try
 * to run its own file as a command.
 */
export function userArgv(argv: readonly string[], main: string, exec: string): string[] {
  const args = [...argv]
  const basename = (value: string) => value.slice(value.lastIndexOf("/") + 1)
  // `bun script.ts a b` -> [/path/bun, script, a, b]; a compiled binary reports
  // [bun, /$bunfs/root/<name>, a, b] on Bun 1.3.14 (argv[0] is the interpreter,
  // not the executable). Strip the interpreter slot and the script/bundle path;
  // a user command literally named `bun` survives because only the leading
  // interpreter slot is removed.
  if (args[0] !== undefined && (args[0] === exec || basename(args[0]) === "bun" || basename(args[0]) === "node")) {
    args.shift()
  }
  if (args[0] === main) args.shift()
  return args
}

/**
 * True when this process is a compiled standalone binary.
 *
 * Measured on Bun 1.3.14: a compiled binary reports
 * `Bun.argv = ["bun", "/$bunfs/root/<name>", ...userArgs]` with `Bun.main` set to
 * that `$bunfs` path and `process.execPath` set to the real ELF path, so
 * `main !== exec` is always true there and distinguishes nothing. Deriving the
 * entry shape from it made the scope inject the bundle path as an extra argument,
 * which hid the supervisor marker and recursed one scope per level
 * (measured 2026-11-10). The bundle mount point is the observable that actually
 * separates the two shapes.
 */
export function isCompiledMain(main: string): boolean {
  return main.startsWith("/$bunfs/")
}

/** argv that re-invokes this launcher under `bun`/the compiled binary. */
export function selfArgv(main: string, exec: string, compiled: boolean): string[] {
  // A compiled binary already carries its bundle: the executable path is the
  // whole invocation, and passing `main` again would become a user argument.
  return compiled ? [exec] : [exec, main]
}

/** The systemd-run argv that enters the per-instance scope. */
export function scopeArgv(input: {
  command: readonly string[]
  main: string
  exec: string
  compiled: boolean
  env?: NodeJS.ProcessEnv
  /** Sibling scopes already alive; the pool is divided by this + 1. */
  existingScopes?: number
  /** Physical RAM in bytes; injectable so the plan is testable off-machine. */
  totalMemory?: number
}): string[] {
  const env = input.env ?? process.env
  const pool = sliceMemoryBytes(env, input.totalMemory)
  // How many instances will share the pool once this one starts.
  const existing = input.existingScopes ?? 0
  const plan = memoryPlan({ poolBytes: pool, instances: existing + 1 })
  return [
    "systemd-run",
    "--user",
    "--scope",
    "--collect",
    `--slice=${SCOPE_SLICE}`,
    "-p",
    "MemoryAccounting=yes",
    // Throttle only. There is deliberately no MemoryMax on the scope: a hard
    // cap is an OOM killer for this cgroup, and an instance that gets killed is
    // exactly what this whole change set exists to prevent. `memory.high`
    // reclaims and slows the process; swap keeps it alive.
    "-p",
    `MemoryHigh=${plan.highBytes}`,
    "-p",
    `MemorySwapMax=${plan.swapBytes}`,
    // The supervisor marker travels as argv, not as an inherited env var: a
    // shell started by the contained command must not look like the supervisor.
    "--",
    ...selfArgv(input.main, input.exec, input.compiled),
    SUPERVISOR_ARG,
    ...input.command,
  ]
}

function printUsage(code: number) {
  const text = [
    "usage: harness <command...>",
    "       harness --version   print this build's identity and exit",
    "",
    "Runs <command> in its own memory-capped scope (harness.slice):",
    `  - MemoryHigh = pool / live instances (throttle); no MemoryMax anywhere`,
    "  - the product is the OOM victim (+1000); the supervisor survives to hand the share back",
    "  - MemoryHigh throttles; a PSI watcher sends SIGUSR1 (relief) at 95% of the share",
    "    and never terminates the product (ADR-017)",
    "  - a crash (code below 128) is retried once with the session; a signal never is",
  ].join("\n")
  console.error(text)
  return code
}

/**
 * Mark the child as the OOM victim, not the supervisor (ADR-014 follow-up).
 *
 * The kernel OOM killer picks the highest badness. If the supervisor is chosen,
 * nobody is left to restart the product and the session is gone. So the
 * supervisor stays at the default score and the *child* is pushed to +1000:
 * the kernel kills the product, the supervisor survives and restarts it with
 * `--session`. Raising another process's score is permitted for the same uid;
 * lowering it needs CAP_SYS_RESOURCE, which is why the terminal's score cannot
 * be reduced and it is protected by a memory cap instead.
 */
/**
 * This process's own OOM score, read from the kernel.
 *
 * The unit file on disk is not proof: the timer can be installed but disabled.
 * The kernel's value is the only fact that says whether the guard is actually
 * protecting us right now.
 */
export function ownOomScore(
  read: (file: string) => string = (file) => fs.readFileSync(file, "utf8"),
): number | undefined {
  try {
    const value = Number(read("/proc/self/oom_score_adj"))
    return Number.isFinite(value) ? value : undefined
  } catch {
    return undefined
  }
}

export function markOomVictim(
  pid: number,
  write: (file: string, value: string) => void = fs.writeFileSync,
  ownScore: () => number | undefined = ownOomScore,
): boolean {
  // A negative score means the root guard is protecting this process right
  // now; marking the child as a victim would undo it for the first seconds of
  // every run. A zero score means no guard is active,
  // so the fallback victim policy must apply.
  const own = ownScore()
  if (own !== undefined && own < 0) return false
  try {
    write(`/proc/${pid}/oom_score_adj`, "1000")
    return true
  } catch (error) {
    console.error(
      `harness: warning: could not mark pid ${pid} as OOM victim: ${error instanceof Error ? error.message : error}`,
    )
    return false
  }
}

/**
 * How long the exit path waits for the leftovers of a scope to die.
 *
 * Bounded on purpose: an exiting instance must not hang on a stuck MCP proxy.
 * SIGTERM for the graceful case, SIGKILL after the timeout for the rest.
 */
const REAP_TIMEOUT_MS = 1_500
const REAP_POLL_MS = 50

interface ReapOptions {
  /** The scope being left. Its `cgroup.procs` names the leftover processes. */
  scope: string
  /** The exiting process itself; never signalled. */
  self?: number
  read?: (file: string) => string
  kill?: (pid: number, signal: NodeJS.Signals) => void
  alive?: (pid: number) => boolean
  sleep?: (ms: number) => Promise<void>
  timeoutMs?: number
  pollMs?: number
}

/**
 * Kill the processes the product left behind in its own scope.
 *
 * `systemd-run --scope --collect` only removes a scope once it is empty. A
 * product that starts an MCP proxy in the scope and exits without it leaves the
 * proxy reparented to `systemd --user` and the scope alive forever — measured
 * 2026-11-12: a `run-….scope` from the previous day held `proxy-standalone.mjs`
 * and `nocowboy __nutausik` for 11 hours and read as a second instance in
 * `systemd-cgls`. It was correctly excluded from the pool (`hasSupervisor` is
 * false), but the scope and its memory were never reclaimed.
 *
 * Only this scope is touched: the caller passes its own path, never the slice.
 * Returns the pids that needed SIGKILL (already gone or unkillable on failure,
 * where the error is swallowed — the exit path must not throw).
 */
export async function reapScope(options: ReapOptions): Promise<number[]> {
  const read = options.read ?? ((file: string) => fs.readFileSync(file, "utf8"))
  const kill = options.kill ?? ((pid: number, signal: NodeJS.Signals) => process.kill(pid, signal))
  const alive =
    options.alive ??
    ((pid: number) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    })
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms))
  const self = options.self ?? process.pid
  const timeoutMs = options.timeoutMs ?? REAP_TIMEOUT_MS
  const pollMs = options.pollMs ?? REAP_POLL_MS

  let pids: number[]
  try {
    pids = read(path.join(options.scope, "cgroup.procs"))
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => Number(line))
      .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== self)
  } catch {
    // The scope is already gone (or cgroup v2 is not mounted): nothing to reap.
    return []
  }
  if (pids.length === 0) return []

  for (const pid of pids) {
    try {
      kill(pid, "SIGTERM")
    } catch {
      // It exited between the read and the signal; that is the outcome we want.
    }
  }
  const deadline = Date.now() + timeoutMs
  let remaining = pids.filter((pid) => alive(pid))
  while (remaining.length > 0 && Date.now() < deadline) {
    await sleep(pollMs)
    remaining = remaining.filter((pid) => alive(pid))
  }
  for (const pid of remaining) {
    try {
      kill(pid, "SIGKILL")
    } catch {
      // Already gone between the last probe and the hard kill.
    }
  }
  trace("reap", { scope: options.scope, signalled: pids, killed: remaining })
  return remaining
}

/**
 * Inspectable seams for the supervisor.
 *
 * `supervisor` is the exit path that gives the share back; it used to be
 * unreachable from a test, which is how a failed spawn could skip the
 * rebalance. Every I/O edge is injectable so the policy — "whatever ends the
 * loop, the share goes back" — is asserted off-machine.
 */
interface SupervisorDeps {
  dir?: string | undefined
  self?: string | undefined
  pool?: number
  spawn?: typeof Bun.spawn
  ensureSlice?: (dir: string) => void
  sleep?: (ms: number) => Promise<void>
  rebalanceShares?: typeof rebalanceMemory
  reap?: (options: ReapOptions) => Promise<number[]>
  markVictim?: (pid: number) => boolean
  log?: (line: string) => void
}

export async function supervisor(
  command: readonly string[],
  env: NodeJS.ProcessEnv,
  deps: SupervisorDeps = {},
): Promise<number> {
  // Tell the root guard which terminal launched us. It may be any emulator —
  // WezTerm, Yakuake, GNOME Terminal, Kitty — and several can be open at once.
  const terminal = registerOwnTerminal(env)
  if (terminal) trace("terminal:registered", { pid: terminal.pid, name: terminal.name, cgroup: terminal.cgroup })
  let argv = [...command]

  const dir = deps.dir === undefined ? sliceDir() : deps.dir
  const pool = deps.pool ?? sliceMemoryBytes(env)
  const self = deps.self === undefined ? selfScopeDir() : deps.self
  const spawn = deps.spawn ?? Bun.spawn
  const ensureSlice = deps.ensureSlice ?? ensureSlicePool
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms))
  const rebalanceShares = deps.rebalanceShares ?? rebalanceMemory
  const reap = deps.reap ?? reapScope
  const markVictim = deps.markVictim ?? markOomVictim
  const log = deps.log ?? ((line: string) => console.error(line))

  let shareBytes = pool
  const rebalance = (exclude?: string) => {
    if (!dir) return
    const plan = rebalanceShares({ dir, poolBytes: pool, exclude })
    shareBytes = plan.highBytes
    log(poolLine(plan))
    trace("rebalance", { ...plan, exclude, self })
  }
  trace("start", { poolBytes: pool, dir, self, argv })
  // The pool ceiling belongs to the slice, not to a single scope.
  if (dir) ensureSlice(dir)
  // A new instance shrinks its neighbours; an exiting one gives the share back
  // before it disappears from the slice.
  rebalance()

  let crashes = 0
  let child: Bun.Subprocess<"inherit", "inherit", "inherit"> | undefined
  let watcher: Bun.Subprocess<"ignore", "ignore", "ignore"> | undefined
  // The watcher's stderr is diagnostic, not a notification. `inherit` wrote its
  // warnings straight into the running TUI's prompt area (2026-11-13).
  let watcherLogFd: number | undefined
  const closeWatcherLog = () => {
    if (watcherLogFd === undefined) return
    try {
      fs.closeSync(watcherLogFd)
    } catch {
      // Already closed.
    }
    watcherLogFd = undefined
  }
  // Leftovers are reaped once per run of the product, and once again on the
  // exit path if a run never got that far (an unstartable command, a throw).
  let reapPending = Boolean(self)
  const reapOwnScope = async () => {
    if (!self) return
    await reap({ scope: self, self: process.pid })
    reapPending = false
  }
  try {
    for (;;) {
      const startedAt = Date.now()
      reapPending = Boolean(self)
      try {
        child = spawn([...argv], { stdin: "inherit", stdout: "inherit", stderr: "inherit" })
      } catch (error) {
        // An unstartable command used to throw out of the supervisor and skip
        // the exit path: the neighbours kept the smaller share the failed
        // instance had forced on them (measured 2026-11-12). Return a status
        // instead; `finally` hands the share back.
        log(
          `harness: failed to start ${argv[0] ?? "command"}: ${error instanceof Error ? error.message : String(error)}`,
        )
        return 127
      }
      // The product is the victim; this process must outlive it to restart it.
      if (child.pid) trace("spawn", { pid: child.pid, argv, shareBytes, oomVictim: markVictim(child.pid) })
      // Event-driven pressure watcher: the same binary re-entered in watch mode.
      // It blocks in poll() on the scope's PSI trigger; no timer, no extra binary.
      if (self && dir) {
        try {
          const watchLog = path.join(Global.Path.state, "memory-watch.log")
          try {
            fs.mkdirSync(path.dirname(watchLog), { recursive: true })
            watcherLogFd = fs.openSync(watchLog, "a")
          } catch {
            watcherLogFd = undefined
          }
          watcher = spawn(
            [
              ...selfArgv(Bun.main, process.execPath, isCompiledMain(Bun.main)),
              WATCH_MARKER,
              String(child.pid),
              String(shareBytes),
              `${self}/memory.pressure`,
              `${self}/memory.stat`,
              dir ?? "",
              String(pool),
              self,
            ],
            { stdin: "ignore", stdout: "ignore", stderr: watcherLogFd ?? "ignore" },
          )
        } catch (error) {
          closeWatcherLog()
          // Losing the watcher degrades pressure handling; losing the product
          // would be worse. Keep running under `memory.high` and say so.
          log(
            `harness: warning: could not start the pressure watcher: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      }
      const code = (await child.exited) ?? 1
      watcher?.kill()
      watcher = undefined
      closeWatcherLog()
      child = undefined
      trace("child:exit", { code, elapsedMs: Date.now() - startedAt })
      // The product is gone, but a proxy it started may not be. Reap the
      // leftovers now: on any later start they would double up, on an exit they would
      // keep the scope alive. This also clears `reapPending`, so the exit path
      // below does not repeat the work.
      await reapOwnScope()
      // ADR-017: only a crash may be retried, and only once. A clean exit is
      // the human closing the product; a signal (code >= 128) is a human or the
      // kernel, and restarting over either is the proof loss this invariant
      // forbids. Resource pressure never reaches here: the watcher does not
      // terminate the product any more.
      if (code === 0) return code
      if (code >= 128) {
        log(`harness: product stopped by a signal (code ${code}); not restarting (ADR-017)`)
        return code
      }
      if (crashes >= CRASH_RESTART_LIMIT) {
        log(`harness: product crashed again (code ${code}); giving up after ${crashes} retry (ADR-017)`)
        return code
      }
      crashes++
      const next = ["nocowboy", ...resumeArgs(lastSessionFile(env))]
      log(`harness: product crashed (code ${code}); restarting once with the session preserved: ${next.join(" ")}`)
      trace("respawn:crash", { code, next, attempt: crashes })
      await sleep(CRASH_RESTART_DELAY_MS)
      argv = next
    }
  } finally {
    // Whatever ended the loop — a clean exit, an unstartable command, a thrown
    // error — this scope stops being an instance. Kill what outlived the
    // product (otherwise `--collect` never removes the scope and it reads as a
    // second instance forever), then give the share back to the survivors.
    if (child && child.exitCode === null) child.kill()
    watcher?.kill()
    closeWatcherLog()
    if (reapPending) await reapOwnScope()
    if (dir) ensureSlice(dir)
    rebalance(self)
  }
}

async function inScope(command: readonly string[], env: NodeJS.ProcessEnv, compiled: boolean): Promise<number> {
  // Divide the pool by the instances that will be alive, including this one.
  // The scope does not exist yet, so `liveScopes` counts the siblings.
  const existingDir = sliceDir()
  const existingScopes = existingDir ? liveScopes(existingDir).length : 0
  const argv = scopeArgv({
    command,
    main: Bun.main,
    exec: process.execPath,
    compiled,
    env,
    existingScopes,
  })
  let child: Bun.Subprocess<"inherit", "inherit", "inherit">
  try {
    child = Bun.spawn(argv, { stdin: "inherit", stdout: "inherit", stderr: "inherit" })
  } catch (error) {
    console.error(`harness: failed to enter the scope: ${error instanceof Error ? error.message : String(error)}`)
    return 127
  }
  try {
    return (await child.exited) ?? 1
  } finally {
    // The child is the foreground command and has exited when this runs; the
    // kill covers an interrupted wait. Owning the handle in `finally` is also
    // what the process-lifecycle rule requires: a spawn must be returned,
    // stored or reaped by its owner, never dropped.
    if (child.exitCode === null) child.kill()
  }
}

export async function main(
  argv: readonly string[] = userArgv(Bun.argv, Bun.main, process.execPath),
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const args = [...(argv[0] === "--" ? argv.slice(1) : argv)]
  // The pressure watcher is the same binary in another mode. It is spawned by
  // the supervisor inside the scope, so it inherits containment and needs no
  // separate artifact.
  if (args[0] === WATCH_MARKER) return watchMain(args.slice(1))
  if (args.length === 0) return printUsage(2)
  if (args[0] === "-h" || args[0] === "--help") return printUsage(0)
  // Answer before entering a scope: `harness-run --version` used to treat the
  // flag as the command, fail with ENOENT and leave the neighbours' shares
  // divided by an instance that never ran (measured 2026-11-12).
  if (args[0] === "-v" || args[0] === "--version") {
    console.log(BuildIdentity.label())
    return 0
  }
  // Explicit re-entry only, and only where the kernel confirms the scope: a
  // stale inherited env var must not turn a user's `harness` call into a
  // supervisor, and a typed `__harness_supervisor__` must not skip the cap.
  const entry = supervisorEntry(args, selfCgroup())
  if (entry === "supervisor") return supervisor(args.slice(1), env)
  if (entry === "refused") {
    console.error(
      `harness: refusing ${SUPERVISOR_ARG} outside ${SCOPE_SLICE}: it is the internal re-entry token of the scope`,
    )
    return 2
  }
  return inScope(args, env, isCompiledMain(Bun.main))
}
