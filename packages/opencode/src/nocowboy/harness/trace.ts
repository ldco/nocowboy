/**
 * Harness trace (ADR-013/014 diagnostics).
 *
 * When `HARNESS_TRACE=1`, the supervisor, the PSI watcher and the rebalancer
 * append one JSON line per event to
 * `${XDG_STATE_HOME:-~/.local/state}/nocowboy/harness-trace.log`.
 *
 * Why a file and not stderr: a failed run is diagnosed after the fact, and the
 * terminal buffer is gone by then. Why JSON lines: they are greppable
 * (`grep '"event":"rebalance"'`) and machine-readable without a parser.
 *
 * Disabled by default: with the flag off this module performs no file access,
 * so the "no background timers / no unexpected I/O" baseline is untouched.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const TRACE_ENV = "HARNESS_TRACE"
export const TRACE_FILE = "harness-trace.log"

export function traceEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env[TRACE_ENV]
  return value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false"
}

export function tracePath(env: NodeJS.ProcessEnv = process.env): string {
  const state = env.XDG_STATE_HOME ?? path.join(os.homedir(), ".local", "state")
  return path.join(state, "nocowboy", TRACE_FILE)
}

/** Append one event. Best effort: tracing must never break the launcher. */
export function trace(event: string, fields: Record<string, unknown> = {}, env: NodeJS.ProcessEnv = process.env): void {
  if (!traceEnabled(env)) return
  try {
    const file = tracePath(env)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), pid: process.pid, event, ...fields }) + "\n")
  } catch {
    // A read-only state dir must not take the launcher down.
  }
}
