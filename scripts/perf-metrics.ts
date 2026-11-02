/**
 * Pure helpers for `scripts/perf-check.ts`.
 *
 * Kept separate from the runner so the aggregation, threshold, process-tree
 * and baseline-comparison logic can be tested without spawning processes.
 */

export const METRIC_NAMES = ["coldStartMs", "versionMs", "tuiFrameMs", "rssMb"] as const
export type MetricName = (typeof METRIC_NAMES)[number]

export type Aggregate = {
  samples: number
  min: number
  median: number
  p95: number
  max: number
}

export type Headroom = {
  latencyRelative: number
  latencyAbsoluteMs: number
  rssRelative: number
  rssAbsoluteMb: number
}

export const DEFAULT_HEADROOM: Headroom = {
  // TUI frame time is scheduler-sensitive: a 50% + 50 ms band catches a real
  // regression without failing a commit on one unlucky run. The gate compares
  // medians; p95 stays in the report as the tail diagnostic.
  latencyRelative: 0.5,
  latencyAbsoluteMs: 50,
  rssRelative: 0.2,
  rssAbsoluteMb: 16,
}

export type TargetMetrics = Record<MetricName, Aggregate>
export type TargetThresholds = Partial<Record<MetricName, number>>

export type BaselineFile = {
  schemaVersion: 1
  measuredAt: string
  runner: RunnerIdentity
  protocol: {
    runs: number
    warmup: number
    targets: string[]
    readyMarker: string
  }
  headroom: Headroom
  targets: Record<string, { metrics: TargetMetrics; thresholds: TargetThresholds }>
}

export type RunnerIdentity = {
  platform: string
  arch: string
  cpu: string
  bun: string
}

export type CurrentTarget = {
  metrics: TargetMetrics
}

export type CurrentRun = {
  targets: Record<string, CurrentTarget>
}

export type GateFailure = {
  target: string
  metric: MetricName | "*"
  kind: "regression" | "missing"
  actual?: number
  threshold?: number
}

export function round(value: number, decimals = 1): number {
  const factor = 10 ** decimals
  return Math.round(value * factor) / factor
}

/** Median + nearest-rank p95 over the finite samples. Throws when empty. */
export function aggregate(values: number[]): Aggregate {
  const samples = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b)
  if (samples.length === 0) throw new Error("aggregate requires at least one finite sample")
  const middle = Math.floor(samples.length / 2)
  const median =
    samples.length % 2 === 0 ? (samples[middle - 1]! + samples[middle]!) / 2 : samples[middle]!
  const rank = Math.ceil(0.95 * samples.length)
  return {
    samples: samples.length,
    min: round(samples[0]!),
    median: round(median),
    p95: round(samples[Math.min(samples.length - 1, rank - 1)]!),
    max: round(samples[samples.length - 1]!),
  }
}

/**
 * Threshold = baseline median + headroom, still derived from the recorded
 * baseline rather than a guessed budget. The gate compares medians; p95 is
 * reported for tail visibility but a single outlier does not fail a commit.
 * Latency: 50% + 50 ms (100 ms baseline -> 200 ms; 1000 ms -> 1550 ms).
 * RSS: 20% + 16 MB (100 MB baseline -> 136 MB).
 */
export function deriveThreshold(metric: MetricName, baselineMedian: number, headroom: Headroom): number {
  if (metric === "rssMb") {
    return round(baselineMedian * (1 + headroom.rssRelative) + headroom.rssAbsoluteMb, 1)
  }
  return round(baselineMedian * (1 + headroom.latencyRelative) + headroom.latencyAbsoluteMs, 0)
}

export function deriveThresholds(metrics: TargetMetrics, headroom: Headroom): TargetThresholds {
  const thresholds: TargetThresholds = {}
  for (const metric of METRIC_NAMES) {
    thresholds[metric] = deriveThreshold(metric, metrics[metric].median, headroom)
  }
  return thresholds
}

/**
 * Compares measured medians against the thresholds recorded in the baseline.
 * Missing targets/metrics are failures, never silent skips.
 */
export function compareToBaseline(baseline: BaselineFile, current: CurrentRun): GateFailure[] {
  const failures: GateFailure[] = []
  for (const [target, measured] of Object.entries(current.targets)) {
    const baselineTarget = baseline.targets[target]
    if (!baselineTarget) {
      failures.push({ target, metric: "*", kind: "missing" })
      continue
    }
    for (const metric of METRIC_NAMES) {
      const threshold = baselineTarget.thresholds[metric]
      if (threshold === undefined) continue
      const sample = measured.metrics[metric]
      if (!sample) {
        failures.push({ target, metric, kind: "missing" })
        continue
      }
      if (sample.median > threshold) {
        failures.push({ target, metric, kind: "regression", actual: sample.median, threshold })
      }
    }
  }
  return failures
}

export function runnerMatches(baseline: BaselineFile, runner: RunnerIdentity): boolean {
  return (
    baseline.runner.platform === runner.platform &&
    baseline.runner.arch === runner.arch &&
    baseline.runner.cpu === runner.cpu
  )
}

// ── Process tree RSS ────────────────────────────────────────────────────────

export type ProcessRow = {
  pid: number
  ppid: number
  rssKb: number
}

/** Parses `/proc/<pid>/status`; returns null when the process vanished. */
export function parseProcStatus(pid: number, text: string): ProcessRow | null {
  const ppid = /^PPid:\s+(\d+)\s*$/m.exec(text)
  const rss = /^VmRSS:\s+(\d+)\s+kB\s*$/m.exec(text)
  if (!ppid || !rss) return null
  return { pid, ppid: Number(ppid[1]), rssKb: Number(rss[1]) }
}

/** Parses `ps -A -o pid=,ppid=,rss=` output (KiB on Linux and macOS). */
export function parsePsRows(text: string): ProcessRow[] {
  const rows: ProcessRow[] = []
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line)
    if (!match) continue
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), rssKb: Number(match[3]) })
  }
  return rows
}

/** Depth-first descendants of `rootPid`, excluding the root itself. */
export function collectDescendantPids(rootPid: number, rows: ProcessRow[]): number[] {
  const children = new Map<number, number[]>()
  for (const row of rows) {
    const list = children.get(row.ppid) ?? []
    list.push(row.pid)
    children.set(row.ppid, list)
  }
  const seen = new Set<number>([rootPid])
  const result: number[] = []
  const stack = [rootPid]
  while (stack.length > 0) {
    const pid = stack.pop()!
    for (const child of children.get(pid) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      result.push(child)
      stack.push(child)
    }
  }
  return result
}

/** Sum of RSS for the root plus every descendant in the snapshot. */
export function sumTreeRssKb(rootPid: number, rows: ProcessRow[]): number {
  const byPid = new Map(rows.map((row) => [row.pid, row.rssKb]))
  let total = byPid.get(rootPid) ?? 0
  for (const pid of collectDescendantPids(rootPid, rows)) total += byPid.get(pid) ?? 0
  return total
}
