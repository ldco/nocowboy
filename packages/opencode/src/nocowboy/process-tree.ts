//
// nocowboy_change — kill a whole process tree, not one process group.
//
// A background runner / TUI boot can call setsid (node-pty, detached shells),
// so a group signal leaves the real work reparented to init. Aborting looked
// like it did nothing and the "ghost" kept burning CPU until its own deadline.
// Walk /proc children, then hit the group, then the root. SIGTERM first, a
// short grace, SIGKILL — descendants are re-walked for the final pass.
//
import { readFileSync, readdirSync } from "node:fs"
import { setTimeout as sleep } from "node:timers/promises"

/** Live descendants of `pid`, deepest first. Empty on non-Linux or if gone. */
export function processDescendants(pid: number): number[] {
  if (process.platform !== "linux" || !Number.isInteger(pid) || pid <= 0) return []
  const out: number[] = []
  const seen = new Set<number>()
  const walk = (parent: number) => {
    let tasks: string[]
    try {
      tasks = readdirSync(`/proc/${parent}/task`)
    } catch {
      return
    }
    for (const task of tasks) {
      let children: string
      try {
        children = readFileSync(`/proc/${parent}/task/${task}/children`, "utf8")
      } catch {
        continue
      }
      for (const token of children.trim().split(/\s+/)) {
        const child = Number(token)
        if (!Number.isInteger(child) || child <= 0 || child === pid || seen.has(child)) continue
        seen.add(child)
        walk(child)
        out.push(child)
      }
    }
  }
  walk(pid)
  return out
}

/** The /proc start time of a pid, used to guard against pid reuse. */
export function processStartTime(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    const rest = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/)
    // Field 22 in proc(5); after the comm field it is index 19.
    return rest[19]
  } catch {
    return undefined
  }
}

export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** SIGTERM/SIGKILL descendants, the group, and the root. Never throws. */
export function signalProcessTree(pid: number, signal: NodeJS.Signals): void {
  if (!Number.isInteger(pid) || pid <= 0) return
  if (process.platform === "win32") return
  for (const child of processDescendants(pid)) {
    try {
      process.kill(child, signal)
    } catch {
      // already gone
    }
  }
  try {
    process.kill(-pid, signal)
  } catch {
    try {
      process.kill(pid, signal)
    } catch {
      // already gone
    }
  }
}

/** Escalating tree kill: SIGTERM, a short grace, SIGKILL. */
export async function killProcessTree(pid: number, opts?: { graceMs?: number; exited?: () => boolean }): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return
  if (process.platform === "win32") {
    const { spawn } = await import("node:child_process")
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill", ["/pid", String(pid), "/f", "/t"], { stdio: "ignore", windowsHide: true })
      killer.once("exit", () => resolve())
      killer.once("error", () => resolve())
    })
    return
  }
  signalProcessTree(pid, "SIGTERM")
  await sleep(opts?.graceMs ?? 750)
  if (opts?.exited?.()) return
  signalProcessTree(pid, "SIGKILL")
}
