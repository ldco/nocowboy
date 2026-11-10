/**
 * Memory-capped launcher for the harness process.
 *
 * Containment plus graceful degradation, in two layers:
 *
 *   L1 (per-scope isolation) — the command runs inside its own user scope with
 *      MemoryMax/MemorySwapMax, so one instance cannot consume the whole
 *      harness.slice budget and starve a second tab.
 *   L2 (graceful supervisor) — a watchdog inside the scope measures `anon`
 *      (memory.stat, never `memory.current`: reclaimable file cache must not
 *      trigger a restart) and sends SIGTERM at 85% of the per-scope cap. The
 *      command then restarts with its own session instead of a kernel SIGKILL.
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

/** Keep in sync with oom-guard.sh: slice is 18G/4G, split evenly per instance. */
export const SCOPE_MEMORY_MAX = "9G"
export const SCOPE_MEMORY_SWAP_MAX = "2G"
export const SCOPE_SLICE = "harness.slice"

/**
 * SIGTERM threshold: 85% of the 9G per-scope cap (~7.6 GiB of anon), leaving
 * ~1.4 GiB of headroom before the kernel's hard cap.
 */
export function defaultSoftLimitBytes(): number {
  return Math.floor((85 * 9 * 1024 * 1024 * 1024) / 100)
}

export const POLL_MS = 2_000
export const RESPAWN_DELAY_MS = 2_000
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
export const SOFT_LIMIT_ENV = "HARNESS_SOFT_LIMIT_BYTES"
export const LAST_SESSION_ENV = "NOCOWBOY_LAST_SESSION_FILE"

export function softLimitBytes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[SOFT_LIMIT_ENV]
  const parsed = raw === undefined ? Number.NaN : Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultSoftLimitBytes()
}

/** Where the TUI records the session this instance owns. */
export function lastSessionFile(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env[LAST_SESSION_ENV]
  if (explicit) return explicit
  const state = env.XDG_STATE_HOME ?? path.join(os.homedir(), ".local", "state")
  return path.join(state, "nocowboy", "last-session")
}

/**
 * Restart arguments for this instance: its own session when the TUI recorded
 * one, otherwise the historical `--continue`. A partial write (empty first
 * line) must not be handed to the CLI as a session id.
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

/** Only the product restarts itself; any other command exits with its status. */
export function shouldRespawn(command: string | undefined): boolean {
  return command !== undefined && path.basename(command) === "nocowboy"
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

export function selfScopeAnon(): number | undefined {
  try {
    return anonBytes(scopeDir(fs.readFileSync("/proc/self/cgroup", "utf8")))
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
}): string[] {
  const env = input.env ?? process.env
  return [
    "systemd-run",
    "--user",
    "--scope",
    "--collect",
    `--slice=${SCOPE_SLICE}`,
    "-p",
    "MemoryAccounting=yes",
    "-p",
    `MemoryMax=${SCOPE_MEMORY_MAX}`,
    "-p",
    `MemorySwapMax=${SCOPE_MEMORY_SWAP_MAX}`,
    // The supervisor marker travels as argv, not as an inherited env var: a
    // shell started by the contained command must not look like the supervisor.
    `--setenv=${SOFT_LIMIT_ENV}=${softLimitBytes(env)}`,
    "--",
    ...selfArgv(input.main, input.exec, input.compiled),
    SUPERVISOR_ARG,
    ...input.command,
  ]
}

function printUsage(code: number) {
  const text = [
    "usage: harness <command...>",
    "",
    "Runs <command> in its own memory-capped scope (harness.slice):",
    `  - per-scope MemoryMax=${SCOPE_MEMORY_MAX}, MemorySwapMax=${SCOPE_MEMORY_SWAP_MAX}`,
    "  - oom_score_adj=900",
    "  - a watchdog sends SIGTERM at ~85% of the cap, then restarts with",
    "    --session <this instance id> (or --continue when it is unknown)",
  ].join("\n")
  console.error(text)
  return code
}

function raiseOomScoreAdj() {
  try {
    fs.writeFileSync("/proc/self/oom_score_adj", "900")
  } catch {
    console.error("harness: warning: could not set oom_score_adj=900")
  }
}

async function supervisor(command: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  raiseOomScoreAdj()
  const soft = softLimitBytes(env)
  const respawn = shouldRespawn(command[0])
  let argv = [...command]

  for (;;) {
    let fired = false
    const child = Bun.spawn(argv, { stdin: "inherit", stdout: "inherit", stderr: "inherit" })
    const timer = setInterval(() => {
      if (fired) return
      const anon = selfScopeAnon()
      if (anon === undefined || anon < soft) return
      fired = true
      console.error(`harness: memory watchdog: anon ${anon} >= ${soft} bytes; SIGTERM pid ${child.pid}`)
      child.kill("SIGTERM")
    }, POLL_MS)

    let code: number
    try {
      code = (await child.exited) ?? 1
    } finally {
      clearInterval(timer)
    }

    if (!fired || !respawn) return code

    const next = ["nocowboy", ...resumeArgs(lastSessionFile(env))]
    console.error(`harness: restarting after graceful shutdown: ${next.join(" ")}`)
    await Bun.sleep(RESPAWN_DELAY_MS)
    argv = next
  }
}

async function inScope(command: readonly string[], env: NodeJS.ProcessEnv, compiled: boolean): Promise<number> {
  const argv = scopeArgv({ command, main: Bun.main, exec: process.execPath, compiled, env })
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
  if (args.length === 0) return printUsage(2)
  if (args[0] === "-h" || args[0] === "--help") return printUsage(0)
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
