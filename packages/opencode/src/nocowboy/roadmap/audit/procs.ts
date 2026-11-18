// Process liveness helpers shared by the audit lock and the verifier registry.

import { readFileSync, rmSync } from "node:fs"

/** Field 22 of `/proc/<pid>/stat`, or undefined when the process is gone. */
export function readProcStartTime(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    // Field 2 (comm) may contain spaces and parens; fields after the LAST ")"
    // start at field 3 (state), so field 22 is index 19 of that slice.
    const close = stat.lastIndexOf(")")
    if (close < 0) return undefined
    const fields = stat
      .slice(close + 2)
      .trim()
      .split(/\s+/)
    const starttime = fields[19]
    return starttime && /^\d+$/.test(starttime) ? starttime : undefined
  } catch {
    return undefined
  }
}

export function procAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException)?.code === "EPERM"
  }
}

export function removeRegistryFile(file: string): void {
  try {
    rmSync(file, { force: true })
  } catch {
    // Already gone.
  }
}
