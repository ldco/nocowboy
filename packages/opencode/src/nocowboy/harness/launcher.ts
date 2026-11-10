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
 * entry with `NOCOWBOY_HARNESS_SUPERVISOR=1`, so systemd never has to expand a
 * variable inside an argv string.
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
export const SUPERVISOR_ENV = "NOCOWBOY_HARNESS_SUPERVISOR"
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

/**
 * User arguments for any entry shape.
 *
 * `bun script.ts a b` gives `[bun, script, a, b]`; a compiled binary gives
 * `[binary, a, b]`. Both must yield `[a, b]`, otherwise the launcher would try
 * to run its own file as a command.
 */
export function userArgv(argv: readonly string[], main: string, exec: string): string[] {
  const start = argv[0] === exec && argv[1] === main ? 2 : 1
  return argv.slice(start)
}

/** argv that re-invokes this launcher under `bun`/the compiled binary. */
export function selfArgv(main: string, exec: string): string[] {
  return main === exec ? [exec] : [exec, main]
}

/** The systemd-run argv that enters the per-instance scope. */
export function scopeArgv(input: {
  command: readonly string[]
  main: string
  exec: string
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
    `--setenv=${SUPERVISOR_ENV}=1`,
    `--setenv=${SOFT_LIMIT_ENV}=${softLimitBytes(env)}`,
    "--",
    ...selfArgv(input.main, input.exec),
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

async function inScope(command: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  const argv = scopeArgv({ command, main: Bun.main, exec: process.execPath, env })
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
  const args = argv[0] === "--" ? argv.slice(1) : argv
  if (args.length === 0) return printUsage(2)
  if (env[SUPERVISOR_ENV] === "1") return supervisor(args, env)
  if (args[0] === "-h" || args[0] === "--help") return printUsage(0)
  return inScope(args, env)
}
