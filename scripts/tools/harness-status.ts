#!/usr/bin/env bun
/**
 * harness-status — read-only snapshot of every instance in `harness.slice`.
 *
 * This exists because a failed run is diagnosed after the fact: by then the
 * terminal is gone and the only question that matters is "what did the memory
 * policy look like". The script reads cgroup files and /proc, prints a table,
 * and never writes anything.
 *
 * Usage:
 *   bun scripts/tools/harness-status.ts
 *   bun scripts/tools/harness-status.ts --json
 *
 * Exit code is 0 for any state (an unhealthy cluster is data, not an error
 * of the reporter); a missing cgroup v2 mount is reported as such.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  expectedShareMb,
  violations,
  type ScopeStatus,
  type SliceSnapshot,
  type TerminalStatus,
} from "../../packages/opencode/src/nocowboy/harness/status"
import { sliceMemoryBytes } from "../../packages/opencode/src/nocowboy/harness/launcher"

const MIB = 1024 * 1024
const SCOPE_SLICE = "harness.slice"
const SUPERVISOR_MARKER = "__harness_supervisor__"
const WATCH_MARKER = "__memory_watch__"

function read(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8").trim()
  } catch {
    return undefined
  }
}

function number(file: string): number | undefined {
  const raw = read(file)
  if (raw === undefined || raw === "max") return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

function selfSliceRoot(): string | undefined {
  const cgroup = read("/proc/self/cgroup")
  if (!cgroup) return undefined
  for (const line of cgroup.split("\n")) {
    const fields = line.split(":")
    if (fields.length < 3 || fields[0] !== "0") continue
    const scope = fields.slice(2).join(":").trim()
    const index = scope.lastIndexOf(`/${SCOPE_SLICE}/`)
    if (index < 0) continue
    return `/sys/fs/cgroup${scope.slice(0, index + SCOPE_SLICE.length + 1)}`
  }
  // The caller may not be inside the slice (for example a plain shell); fall
  // back to the standard user slice location.
  return `/sys/fs/cgroup/user.slice/user-${process.getuid?.() ?? 1000}.slice/user@${process.getuid?.() ?? 1000}.service/${SCOPE_SLICE}/`
}

function pids(scope: string): number[] {
  const raw = read(path.join(scope, "cgroup.procs"))
  if (!raw) return []
  return raw
    .split("\n")
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isFinite(pid) && pid > 0)
}

function hasMarker(pid: number, marker: string): boolean {
  const cmdline = read(`/proc/${pid}/cmdline`)
  return cmdline !== undefined && cmdline.includes(marker)
}

function anonOf(scope: string): number | undefined {
  const raw = read(path.join(scope, "memory.stat"))
  if (!raw) return undefined
  for (const line of raw.split("\n")) {
    const fields = line.trim().split(/\s+/)
    if (fields[0] === "anon" && fields[1]) {
      const value = Number(fields[1])
      if (Number.isFinite(value)) return value
    }
  }
  return undefined
}

function mb(file: string): number | undefined {
  const raw = read(file)
  if (raw === undefined || raw === "max") return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? Math.round(value / MIB) : undefined
}

function scopeStatus(scope: string): ScopeStatus {
  const procs = pids(scope)
  const anon = anonOf(scope)
  const warnings: string[] = []
  const status: ScopeStatus = {
    scope: path.basename(scope),
    pids: procs.length,
    supervisor: procs.some((pid) => hasMarker(pid, SUPERVISOR_MARKER)),
    watcher: procs.some((pid) => hasMarker(pid, WATCH_MARKER)),
    anonMb: anon === undefined ? undefined : Math.round(anon / MIB),
    highMb: mb(path.join(scope, "memory.high")),
    maxMb: mb(path.join(scope, "memory.max")),
    swapMb: mb(path.join(scope, "memory.swap.max")),
    warnings,
  }
  if (procs.length > 0 && !status.supervisor) warnings.push("orphan: processes without a supervisor")
  if (status.supervisor && !status.watcher) warnings.push("no PSI watcher")
  if (status.anonMb !== undefined && status.highMb !== undefined && status.anonMb > status.highMb) {
    warnings.push("throttling: anon above memory.high")
  }
  if (status.anonMb !== undefined && status.maxMb !== undefined && status.anonMb > status.maxMb) {
    warnings.push("OOM imminent: anon above memory.max")
  }
  return status
}

function pidByCmdline(match: (cmdline: string) => boolean): number | undefined {
  for (const name of fs.existsSync("/proc") ? fs.readdirSync("/proc") : []) {
    const pid = Number(name)
    if (!Number.isFinite(pid) || pid <= 0) continue
    const cmd = read(`/proc/${pid}/cmdline`)
    if (cmd && match(cmd)) return pid
  }
  return undefined
}

function registeredTerminals(): TerminalStatus[] {
  const runtime = process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 1000}`
  const dir = path.join(runtime, "nocowboy", "terminals")
  if (!fs.existsSync(dir)) return []
  const found: TerminalStatus[] = []
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith(".json")) continue
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, entry), "utf8")) as {
        pid?: number
        name?: string
      }
      if (typeof data.pid !== "number" || !fs.existsSync(`/proc/${data.pid}`)) continue
      found.push({
        pid: data.pid,
        name: typeof data.name === "string" ? data.name : "?",
        adj: Number(read(`/proc/${data.pid}/oom_score_adj`)),
        score: Number(read(`/proc/${data.pid}/oom_score`)),
      })
    } catch {
      // A file written by an older build or a dying process: ignore.
    }
  }
  return found
}

function guardStatus(): import("../../packages/opencode/src/nocowboy/harness/status").GuardStatus {
  const installed = fs.existsSync("/etc/systemd/system/nocowboy-terminal-guard.timer")
  // enabled = the unit is linked into timers.target; a disabled unit is a file
  // that protects nothing.
  const enabled = fs.existsSync("/etc/systemd/system/timers.target.wants/nocowboy-terminal-guard.timer")
  const terminal = pidByCmdline((cmd) => cmd.includes("wezterm-gui"))
  const nocowboy = pidByCmdline((cmd) => cmd.endsWith("nocowboy") || cmd.includes("/nocowboy\u0000"))
  const adj = (pid?: number) => (pid === undefined ? undefined : Number(read(`/proc/${pid}/oom_score_adj`)))
  const score = (pid?: number) => (pid === undefined ? undefined : Number(read(`/proc/${pid}/oom_score`)))
  return {
    installed,
    enabled,
    terminalAdj: Number.isFinite(adj(terminal)) ? adj(terminal) : undefined,
    terminalScore: Number.isFinite(score(terminal)) ? score(terminal) : undefined,
    nocowboyAdj: Number.isFinite(adj(nocowboy)) ? adj(nocowboy) : undefined,
    nocowboyScore: Number.isFinite(score(nocowboy)) ? score(nocowboy) : undefined,
    terminals: registeredTerminals(),
  }
}

export function snapshot(): SliceSnapshot {
  const slice = selfSliceRoot()!
  const entries = (() => {
    try {
      return fs
        .readdirSync(slice, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.endsWith(".scope"))
        .map((entry) => path.join(slice, entry.name))
    } catch {
      return []
    }
  })()
  const scopes = entries.map(scopeStatus)
  const anonSumMb = entries.reduce((sum, scope) => sum + Math.round((anonOf(scope) ?? 0) / MIB), 0)
  return {
    slice,
    sliceMaxMb: mb(path.join(slice, "memory.max")),
    sliceCurrentMb: mb(path.join(slice, "memory.current")),
    anonSumMb,
    scopes,
    guard: guardStatus(),
  }
}

function pad(value: string | number | undefined, width: number): string {
  return String(value ?? "-").padEnd(width)
}

function render(data: ReturnType<typeof snapshot>): string {
  const lines: string[] = []
  lines.push(
    `slice: ${data.slice}`,
    `slice memory: current=${data.sliceCurrentMb ?? "-"} MiB  max=${data.sliceMaxMb ?? "-"} MiB  anonSum=${data.anonSumMb} MiB  pool=${Math.round(sliceMemoryBytes() / MIB)} MiB`,
    data.guard
      ? `oom guard: installed=${data.guard.installed ? "yes" : "NO"} enabled=${
          data.guard.enabled ? "yes" : "NO"
        }  ` +
        `terminal adj=${data.guard.terminalAdj ?? "-"} score=${data.guard.terminalScore ?? "-"}  ` +
        `nocowboy adj=${data.guard.nocowboyAdj ?? "-"} score=${data.guard.nocowboyScore ?? "-"}` +
        `  terminals registered=${data.guard.terminals.length}`
      : "",
    "",
  )
  if (data.guard?.terminals.length) {
    for (const terminal of data.guard.terminals) {
      lines.push(
        `  terminal ${terminal.name} pid=${terminal.pid} adj=${terminal.adj ?? "-"} score=${terminal.score ?? "-"}`,
      )
    }
    lines.push("")
  }
  if (data.guard?.installed && !data.guard.enabled) {
    lines.push(
      "  ! root OOM guard is installed but DISABLED: the kernel can still pick the terminal as a victim.",
      "    Enable it: bash scripts/tools/install-terminal-guard.sh",
      "",
    )
  } else if (data.guard && !data.guard.installed) {
    lines.push(
      "  ! root OOM guard is not installed: the kernel can still pick the terminal or NoCowboy as a victim.",
      "    Install it once: bash scripts/tools/install-terminal-guard.sh",
      "",
    )
  } else if (data.guard && (data.guard.terminalAdj ?? 0) >= 0) {
    lines.push("  ! guard installed but terminal oom_score_adj is not negative yet (timer runs every 10s)")
    lines.push("")
  }
  if (data.scopes.length === 0) {
    lines.push("no scopes in harness.slice")
    return lines.join("\n")
  }
  lines.push(
    pad("scope", 38) +
      pad("pids", 6) +
      pad("anon", 9) +
      pad("high", 9) +
      pad("max", 9) +
      pad("swap", 9) +
      pad("supervisor", 12) +
      "watcher",
  )
  for (const s of data.scopes) {
    lines.push(
      pad(s.scope, 38) +
        pad(s.pids, 6) +
        pad(s.anonMb, 9) +
        pad(s.highMb, 9) +
        pad(s.maxMb, 9) +
        pad(s.swapMb, 9) +
        pad(s.supervisor ? "yes" : "no", 12) +
        (s.watcher ? "yes" : "no"),
    )
    for (const warning of s.warnings) lines.push(`  ! ${s.scope}: ${warning}`)
  }
  return lines.join("\n")
}

if (import.meta.main) {
  const data = snapshot()
  if (process.argv.includes("--json")) console.log(JSON.stringify(data, null, 2))
  else console.log(render(data))
  if (process.argv.includes("--assert")) {
    const poolBytes = sliceMemoryBytes()
    let found = violations(data, poolBytes)
    // A rebalance is not atomic (scope by scope), so give it one beat before
    // declaring a violation: a transient mismatch must not block a commit.
    if (found.length > 0) {
      await Bun.sleep(400)
      found = violations(snapshot(), poolBytes)
    }
    if (found.length > 0) {
      console.error(`\nFAIL: ${found.length} harness invariant(s) violated`)
      for (const item of found) console.error(`  - ${item}`)
      process.exit(1)
    }
    console.log("\nOK: harness invariants hold")
  }
}
