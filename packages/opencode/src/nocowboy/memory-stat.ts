/**
 * Reading the process's own anonymous memory from cgroup v2.
 *
 * Two very different callers need the same number: the in-process guard
 * (`memory-guard.ts`) decides when to free memory, and the harness launcher
 * decides when to SIGTERM the scope. They must agree on what "memory" means —
 * `anon`, not `memory.current`: reclaimable file cache would otherwise trigger
 * a restart that frees nothing.
 *
 * Kept free of aliases and other imports so the launcher can load it from a
 * plain Bun script, outside the app's module graph.
 */
import fs from "node:fs"

export const DEFAULT_CGROUP_STAT = "/sys/fs/cgroup/memory.stat"

/** Parses the `anon` line of a cgroup v2 memory.stat file. */
export function parseAnon(stat: string): number | undefined {
  for (const line of stat.split("\n")) {
    const fields = line.trim().split(/\s+/)
    if (fields[0] !== "anon" || fields.length < 2) continue
    const value = Number(fields[1])
    if (Number.isFinite(value) && value >= 0) return value
  }
  return undefined
}

export function readCgroupAnon(file = DEFAULT_CGROUP_STAT): number | undefined {
  try {
    return parseAnon(fs.readFileSync(file, "utf8"))
  } catch {
    // Not every platform has cgroup v2 (macOS, Windows, containers without the
    // mount). The caller falls back to RSS, which over-counts file cache but
    // still moves when the process actually grows.
    return undefined
  }
}
