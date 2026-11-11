/**
 * Reading the process's own anonymous memory from cgroup v2.
 *
 * Two very different callers need the same number: the in-process guard
 * (`memory-guard.ts`) decides when to free memory, and the harness launcher
 * decides when to SIGTERM the scope. They must agree on what "memory" means —
 * `anon`, not `memory.current`: reclaimable file cache would otherwise trigger
 * a restart that frees nothing.
 *
 * The scope matters, not only the metric. The launcher measures the harness
 * scope it created for one instance. The in-process guard used to read
 * `/sys/fs/cgroup/memory.stat` — the **root** cgroup — so it measured every
 * process on the machine: 8-20 GiB of system anon against a 0.4-0.8 GiB
 * process, reported once a minute as "memory pressure" (measured 2026-11-11).
 * A process outside an isolated harness scope must never read a shared
 * ancestor cgroup: its `anon` belongs to the whole terminal session.
 *
 * Kept free of aliases and other imports so the launcher can load it from a
 * plain Bun script, outside the app's module graph.
 */
import fs from "node:fs"

/** Mount point of cgroup v2. Reading its `memory.stat` is the whole machine. */
export const CGROUP_ROOT = "/sys/fs/cgroup"

/** Root cgroup stat path. Kept as an explicit name: it is NOT this process. */
export const DEFAULT_CGROUP_STAT = `${CGROUP_ROOT}/memory.stat`

/** The slice the harness launcher creates one capped scope per instance in. */
export const SCOPE_SLICE = "harness.slice"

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

/** this process's cgroup lines, or undefined when procfs is unavailable. */
export function selfCgroup(): string | undefined {
  try {
    return fs.readFileSync("/proc/self/cgroup", "utf8")
  } catch {
    return undefined
  }
}

/**
 * `memory.stat` of the cgroup this process alone lives in.
 *
 * Returns `undefined` unless the process is inside a harness scope. A shell, an
 * editor-spawned process or a dev run shares a cgroup with the rest of the
 * terminal session; reading that `anon` describes the session, not the process,
 * and turns every observation into false pressure. Callers must fall back to
 * RSS in that case (see `readScopeAnon`).
 */
export function selfScopeStatPath(cgroup = selfCgroup()): string | undefined {
  if (!cgroup) return undefined
  for (const line of cgroup.split("\n")) {
    const fields = line.split(":")
    if (fields.length < 3 || fields[0] !== "0") continue
    const scope = fields.slice(2).join(":").trim()
    if (scope.length === 0) continue
    if (!scope.includes(`/${SCOPE_SLICE}/`)) continue
    return `${CGROUP_ROOT}${scope}/memory.stat`
  }
  return undefined
}

/**
 * `anon` of this process's own isolated scope, or `undefined` when the process
 * is not in one (the caller then uses RSS instead of a shared ancestor cgroup).
 */
export function readScopeAnon(cgroup = selfCgroup()): number | undefined {
  const file = selfScopeStatPath(cgroup)
  if (!file) return undefined
  return readCgroupAnon(file)
}
