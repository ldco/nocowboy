/**
 * Slice-relative memory shares (ADR-014).
 *
 * This module owns everything the supervisor and the PSI watcher both need to
 * divide the pool: the plan arithmetic, the live-scope scan and the cgroup
 * writes. It exists so `memory-watch` does not import `launcher` (which imports
 * `memory-watch` for the watch marker) — the two are siblings of one policy,
 * not parent and child.
 */
import fs from "node:fs"
import path from "node:path"
import { trace } from "./trace" // nocowboy_change - HARNESS_TRACE diagnostics

/**
 * Memory plan for one instance inside a shared pool (ADR-014).
 *
 * The old constants were `MemoryMax=9G` per instance: exactly half of the
 * 18 GiB slice, which is silently wrong the moment a third instance starts
 * (3 × 9G = 27G > 18G). Every instance now gets an equal share of the *live*
 * pool:
 *
 * - `highBytes` = pool / N — the throttle. Exceeding it slows allocations and
 *   reclaims into swap; the process keeps running.
 * - `swapBytes` = pool / N — eviction is shared the same way as memory, so one
 *   instance cannot swap out the others.
 *
 * There is no `maxBytes`: the hard cap was removed on purpose (an instance is
 * never killed by the budget). The slice and every scope are cleared to
 * `memory.max = max` whenever the plan is applied.
 */
export interface MemoryPlan {
  /** Divisor actually used: at least 1, so the share is never a division by zero. */
  instances: number
  /**
   * Instances alive when the plan was made. It differs from `instances` only in
   * the last-instance case (0 alive, divisor 1). User-facing output must read
   * this field: "across 1 instance(s)" while nothing is alive is a lie.
   */
  liveInstances: number
  poolBytes: number
  highBytes: number
  swapBytes: number
}

export function memoryPlan(input: { poolBytes: number; instances: number }): MemoryPlan {
  const liveInstances = Math.max(0, Math.floor(input.instances))
  const instances = Math.max(1, liveInstances)
  const poolBytes = Math.max(1, Math.floor(input.poolBytes))
  const share = Math.floor(poolBytes / instances)
  return { instances, liveInstances, poolBytes, highBytes: share, swapBytes: share }
}

/**
 * The one human-readable line about the pool.
 *
 * It reports the live count, not the divisor: after the last instance exits the
 * plan still divides by 1 (the arithmetic is fine), but nothing shares it. A
 * stale "across 1 instance(s); share …" after the final exit reads as "another
 * instance is still running", which is exactly the confusion this fixes.
 */
export function poolLine(plan: MemoryPlan): string {
  if (plan.liveInstances === 0) {
    return `harness: memory pool ${plan.poolBytes} bytes; no live instances`
  }
  return `harness: memory pool ${plan.poolBytes} bytes across ${plan.liveInstances} instance(s); share ${plan.highBytes}`
}

/**
 * Scope directories that host a real harness instance.
 *
 * Two kinds of scope must not count:
 * - a dead scope whose directory survived a crash;
 * - a scope that only holds leftover children (an orphaned MCP proxy). It has
 *   processes but no supervisor, so it is not an instance and must not shrink
 *   the share of the instances that are actually running.
 *
 * The supervisor is the process carrying `__harness_supervisor__` in its argv;
 * it lives in the scope it created.
 */
export function liveScopes(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.endsWith(".scope"))
      .map((entry) => path.join(dir, entry.name))
      .filter((scope) => hasSupervisor(scope))
  } catch {
    return []
  }
}

export const SUPERVISOR_MARKER = "__harness_supervisor__"

export function hasSupervisor(scope: string): boolean {
  let pids: string[]
  try {
    pids = fs
      .readFileSync(path.join(scope, "cgroup.procs"), "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  } catch {
    return false
  }
  for (const pid of pids) {
    try {
      const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8")
      if (cmdline.includes(SUPERVISOR_MARKER)) return true
    } catch {
      // The process exited between the two reads; it is not an instance.
    }
  }
  return false
}

/**
 * Re-apply the plan to every live scope in the slice.
 *
 * A new instance must shrink the neighbours, not only itself: otherwise the
 * first instance keeps a 9 GiB share forever and the third one starts already
 * over the pool. Writing memory.high/memory.swap.max is allowed for the slice
 * owner (verified on the target machine); failures are reported and ignored so
 * a read-only cgroup mount degrades to "no throttle", never to a crash.
 */
export function rebalanceMemory(input: {
  dir: string
  poolBytes: number
  scopes?: string[]
  /** A scope that is leaving: it must not be counted, nor written to. */
  exclude?: string
}): MemoryPlan {
  const scopes = (input.scopes ?? liveScopes(input.dir)).filter((scope) => scope !== input.exclude)
  const plan = memoryPlan({ poolBytes: input.poolBytes, instances: scopes.length })
  for (const scope of scopes) {
    // An instance started before this change still carries a hard `memory.max`
    // (9G once, then pool). Clear it: a leftover cap is still a kill switch.
    writeCgroup(path.join(scope, "memory.max"), "max")
    writeCgroup(path.join(scope, "memory.high"), plan.highBytes)
    writeCgroup(path.join(scope, "memory.swap.max"), plan.swapBytes)
  }
  return plan
}

/**
 * Clear any hard cap on the slice.
 *
 * Earlier revisions installed `memory.max` on the slice and on every scope.
 * Both are OOM killers for their cgroup, so a surviving instance could be
 * killed for "using too much" of a pool that had room. The pool is enforced by
 * `memory.high` shares only; this function removes leftovers from older builds.
 */
export function ensureSlicePool(dir: string): void {
  // No hard cap on the slice either: the pool is enforced by `memory.high`
  // shares, and a slice-wide `memory.max` would be another kill switch.
  writeCgroup(path.join(dir, "memory.max"), "max")
  trace("slice:no-max", { dir })
}


function writeCgroup(file: string, value: number | string): void {
  try {
    fs.writeFileSync(file, String(value))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`harness: warning: could not write ${file}: ${message}`)
    trace("cgroup:error", { file, value: String(value), message })
  }
}

