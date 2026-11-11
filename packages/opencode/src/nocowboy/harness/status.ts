/**
 * Pure health rules for `harness-status --assert` (ADR-014 hard gate).
 *
 * Kept out of the script so they can be tested without cgroup v2: the gate must
 * fail on a lost share or a missing watcher, exactly the two regressions that
 * were found by hand on 2026-11-11.
 */
const MIB = 1024 * 1024

export interface ScopeStatus {
  scope: string
  pids: number
  supervisor: boolean
  watcher: boolean
  anonMb?: number
  highMb?: number
  maxMb?: number
  swapMb?: number
  warnings: string[]
}

export interface TerminalStatus {
  pid: number
  name: string
  adj?: number
  score?: number
}

export interface GuardStatus {
  /** The root timer that exempts the terminal and NoCowboy from kernel OOM. */
  installed: boolean
  /** The timer is enabled (it will run); installed-but-disabled protects nothing. */
  enabled: boolean
  terminalAdj?: number
  terminalScore?: number
  nocowboyAdj?: number
  nocowboyScore?: number
  /** Terminals registered by running harness instances (any emulator). */
  terminals: TerminalStatus[]
}

export interface SliceSnapshot {
  slice: string
  sliceMaxMb?: number
  sliceCurrentMb?: number
  anonSumMb: number
  scopes: ScopeStatus[]
  guard?: GuardStatus
}

/**
 * What every live scope must throttle at: the pool split by live instances.
 *
 * The pool, not the slice `memory.max`: ADR-014 removed the hard cap, so
 * `memory.max` is `max` and a share derived from it is undefined (the gate was
 * vacuous). ADR-016 passes the pool explicitly.
 *
 * `poolBytes` is in BYTES and the arithmetic mirrors the launcher exactly:
 * `share.ts` writes `memory.high = Math.floor(poolBytes / N)`, and the reader
 * turns it back into MiB with `Math.round(bytes / MiB)`. Dividing a MiB-rounded
 * pool here instead drifted by 1 MiB for many (pool, N) pairs (measured ~35
 * percent of N=2..6 cases, e.g. pool 2048 MiB / N 3: launcher 683 MiB, gate
 * 682 MiB), a persistent false FAIL rather than a rebalance race.
 */
export function expectedShareMb(poolBytes: number | undefined, liveCount: number): number | undefined {
  if (poolBytes === undefined || liveCount <= 0) return undefined
  return Math.round(Math.floor(poolBytes / liveCount) / MIB)
}

/**
 * Invariants that make a cluster unhealthy. An unreturned share or a missing
 * PSI watcher is a failure, not a note: that is precisely how a survivor stayed
 * throttled at pool/2 after a `kill -9` neighbour.
 */
export function violations(data: SliceSnapshot, poolBytes: number | undefined): string[] {
  const live = data.scopes.filter((scope) => scope.supervisor)
  const expected = expectedShareMb(poolBytes, live.length)
  const found: string[] = []
  for (const scope of live) {
    if (!scope.watcher) found.push(`${scope.scope}: supervisor without a PSI watcher`)
    if (expected !== undefined && scope.highMb !== undefined && scope.highMb !== expected) {
      found.push(
        `${scope.scope}: memory.high=${scope.highMb} MiB, expected ${expected} MiB for ${live.length} live instance(s)`,
      )
    }
  }
  return found
}
