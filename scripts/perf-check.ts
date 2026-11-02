#!/usr/bin/env bun
/**
 * Reproducible performance gate.
 *
 * Two targets are measured separately and never mixed:
 *   source   — `bun run --conditions=browser src/index.ts`
 *   compiled — the binary produced by `bun run script/build.ts`
 *
 * Metrics per target:
 *   coldStartMs — wall time from spawn to exit for `--version`
 *   versionMs   — wall time from spawn to the first byte of `--version` output
 *   tuiFrameMs  — wall time from spawn to the TUI machine-readable ready marker
 *   rssMb       — peak RSS of the whole process tree (root + descendants) during TUI startup
 *
 * Usage:
 *   bun run scripts/perf-check.ts --check                 # gate against scripts/perf-baseline.json
 *   bun run scripts/perf-check.ts --update-baseline       # record this runner's baseline
 *   bun run scripts/perf-check.ts --check --build         # build the compiled target if missing
 *   bun run scripts/perf-check.ts --check --targets source
 *
 * Exit codes: 0 pass, 1 threshold regression, 2 missing dependency / harness failure.
 *
 * Thresholds are derived from the recorded baseline median plus documented headroom
 * (see DEFAULT_HEADROOM in perf-metrics.ts). No hardcoded target budgets gate the run.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import os from "node:os"
import {
  aggregate,
  collectDescendantPids,
  compareToBaseline,
  DEFAULT_HEADROOM,
  deriveThresholds,
  METRIC_NAMES,
  parseProcStatus,
  parsePsRows,
  runnerMatches,
  sumTreeRssKb,
  type BaselineFile,
  type MetricName,
  type ProcessRow,
  type RunnerIdentity,
  type TargetMetrics,
} from "./perf-metrics"
import {
  parseReadyMarkerLine,
  READY_MARKER_ENV,
  READY_MARKER_PREFIX,
  type ReadyMarker,
} from "../packages/opencode/src/nocowboy/perf/ready-marker"

const ROOT = join(import.meta.dir, "..")
const PKG_DIR = join(ROOT, "packages", "opencode")
const BASELINE_PATH = join(ROOT, "scripts", "perf-baseline.json")
const ARTIFACTS_DIR = join(PKG_DIR, ".artifacts", "perf")

const TARGET_IDS = ["source", "compiled"] as const
type TargetId = (typeof TARGET_IDS)[number]

class InfraError extends Error {}

// ── CLI ─────────────────────────────────────────────────────────────────────

type Options = {
  mode: "check" | "update"
  runs: number
  warmup: number
  targets: TargetId[]
  build: boolean
  compiledBin?: string
  timeoutMs: number
  allowRunnerMismatch: boolean
}

function usage(): string {
  return [
    "usage: bun run scripts/perf-check.ts [--check | --update-baseline] [options]",
    "",
    "  --check                  gate against scripts/perf-baseline.json (default)",
    "  --update-baseline        record a fresh baseline on this runner",
    "  --targets <list>         source,compiled (default: both)",
    "  --runs <n>               measured runs per target (default: 5)",
    "  --warmup <n>             unmeasured warmup runs (default: 1)",
    "  --build                  build the compiled target when the binary is missing",
    "  --compiled-bin <path>    use an explicit compiled binary",
    "  --timeout-ms <n>         TUI ready-marker timeout (default: 20000)",
    "  --allow-runner-mismatch  allow checking a baseline from another runner",
  ].join("\n")
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    mode: "check",
    runs: 5,
    warmup: 1,
    targets: [...TARGET_IDS],
    build: false,
    timeoutMs: 20_000,
    allowRunnerMismatch: false,
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    const value = () => {
      const next = argv[++index]
      if (!next) throw new InfraError(`${arg} requires a value`)
      return next
    }
    if (arg === "--check") options.mode = "check"
    else if (arg === "--update-baseline") options.mode = "update"
    else if (arg === "--build") options.build = true
    else if (arg === "--allow-runner-mismatch") options.allowRunnerMismatch = true
    else if (arg === "--targets") {
      const requested = value().split(",").map((item) => item.trim()).filter(Boolean)
      const invalid = requested.filter((item) => !TARGET_IDS.includes(item as TargetId))
      if (invalid.length > 0) throw new InfraError(`unknown target(s): ${invalid.join(", ")}`)
      options.targets = requested as TargetId[]
    } else if (arg === "--runs") {
      options.runs = positiveInt(arg, value())
      if (options.runs < 3) throw new InfraError("--runs must be at least 3 for a meaningful aggregate")
    } else if (arg === "--warmup") {
      options.warmup = positiveInt(arg, value(), 0)
    } else if (arg === "--timeout-ms") {
      options.timeoutMs = positiveInt(arg, value())
    } else if (arg === "--compiled-bin") {
      options.compiledBin = value()
    } else if (arg === "--help" || arg === "-h") {
      console.log(usage())
      process.exit(0)
    } else {
      throw new InfraError(`unknown argument: ${arg}\n\n${usage()}`)
    }
  }
  return options
}

function positiveInt(flag: string, raw: string, minimum = 1): number {
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < minimum) {
    throw new InfraError(`${flag} must be an integer >= ${minimum}`)
  }
  return parsed
}

// ── Runner / targets ────────────────────────────────────────────────────────

function runnerIdentity(): RunnerIdentity {
  return {
    platform: process.platform,
    arch: process.arch,
    cpu: (os.cpus()[0]?.model ?? "unknown").trim(),
    bun: Bun.version,
  }
}

function resolveCompiledBinary(explicit?: string): string | undefined {
  if (explicit) return existsSync(explicit) ? explicit : undefined
  const dist = join(PKG_DIR, "dist")
  if (!existsSync(dist)) return undefined
  for (const entry of readdirSync(dist, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const manifest = join(dist, entry.name, "package.json")
    if (!existsSync(manifest)) continue
    let meta: { os?: string[]; cpu?: string[] }
    try {
      meta = JSON.parse(readFileSync(manifest, "utf-8")) as { os?: string[]; cpu?: string[] }
    } catch {
      continue
    }
    if (meta.os && !meta.os.includes(process.platform)) continue
    if (meta.cpu && !meta.cpu.includes(process.arch)) continue
    const binary = join(dist, entry.name, "bin", "nocowboy")
    if (existsSync(binary)) return binary
  }
  return undefined
}

type Target = {
  id: TargetId
  label: string
  command: (args: string[]) => string[]
  cwd: string
  sandbox: string
  env: Record<string, string | undefined>
}

function baseEnv(): Record<string, string | undefined> {
  return {
    ...process.env,
    [READY_MARKER_ENV]: "1",
    NOCOWBOY_DISABLE_PROJECT_CONFIG: "1",
    NOCOWBOY_DISABLE_AUTOUPDATE: "1",
    NOCOWBOY_DISABLE_MODELS_FETCH: "1",
    NOCOWBOY_DISABLE_LSP_DOWNLOAD: "1",
    NOCOWBOY_CONFIG_CONTENT: JSON.stringify({ mcp: {}, indexing: { enabled: false } }),
    TERM: "xterm-256color",
  }
}

function resetSandbox(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
  for (const sub of ["home", "config", "data", "cache", "state"]) mkdirSync(join(dir, sub), { recursive: true })
}

type SandboxPaths = { root: string; home: string; db: string }

function prepareSandbox(target: Target, kind: "version" | "tui"): SandboxPaths {
  const root = join(target.sandbox, kind)
  if (kind === "version") resetSandbox(root)
  else if (!existsSync(root)) resetSandbox(root)
  return { root, home: join(root, "home"), db: join(root, "nocowboy.db") }
}

function startTargets(options: Options): Target[] {
  const targets: Target[] = []
  if (options.targets.includes("source")) {
    const sandbox = join(ARTIFACTS_DIR, "source")
    targets.push({
      id: "source",
      label: "source (bun src/index.ts)",
      command: (args) => [process.execPath, "run", "--conditions=browser", "src/index.ts", ...args],
      cwd: PKG_DIR,
      sandbox,
      env: baseEnv(),
    })
  }
  if (options.targets.includes("compiled")) {
    let binary = resolveCompiledBinary(options.compiledBin)
    if (!binary && options.build) {
      console.error("[perf] compiled binary missing — building packages/opencode with --single")
      const result = Bun.spawnSync([process.execPath, "run", "script/build.ts", "--single"], {
        cwd: PKG_DIR,
        stdout: "inherit",
        stderr: "inherit",
      })
      if (result.exitCode !== 0) {
        throw new InfraError(`build failed with exit code ${result.exitCode}`)
      }
      binary = resolveCompiledBinary(options.compiledBin)
    }
    if (!binary) {
      throw new InfraError(
        "compiled target not found (looked under packages/opencode/dist/*/bin/nocowboy). " +
          "Run with --build, or build it first: bun run --cwd packages/opencode script/build.ts --single",
      )
    }
    const sandbox = join(ARTIFACTS_DIR, "compiled")
    targets.push({
      id: "compiled",
      label: `compiled (${relative(ROOT, binary)})`,
      command: (args) => [binary!, ...args],
      cwd: PKG_DIR,
      sandbox,
      env: baseEnv(),
    })
  }
  return targets
}

// ── Process tree RSS + teardown ─────────────────────────────────────────────

function readProcessTable(): ProcessRow[] {
  if (process.platform === "linux") {
    const rows: ProcessRow[] = []
    for (const entry of readdirSync("/proc", { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue
      const pid = Number(entry.name)
      try {
        const row = parseProcStatus(pid, readFileSync(`/proc/${pid}/status`, "utf-8"))
        if (row) rows.push(row)
      } catch {
        // The process exited between readdir and read — absence is expected.
      }
    }
    return rows
  }
  if (process.platform === "win32") {
    throw new InfraError("process-tree RSS sampling is not implemented on win32")
  }
  const out = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid=,rss="], { stdout: "pipe", stderr: "pipe" })
  if (out.exitCode !== 0) throw new InfraError("ps failed while sampling process-tree RSS")
  return parsePsRows(new TextDecoder().decode(out.stdout))
}

function startSampler(rootPid: number) {
  let peakKb = 0
  let ticks = 0
  const tick = () => {
    try {
      peakKb = Math.max(peakKb, sumTreeRssKb(rootPid, readProcessTable()))
      ticks++
    } catch {
      // A transient /proc read failure must not abort the measured run.
    }
  }
  tick()
  const timer = setInterval(tick, 20)
  return {
    stop() {
      clearInterval(timer)
      tick()
      return { peakRssMb: peakKb / 1024, samples: ticks }
    },
  }
}

function terminateTree(rootPid: number, signal: NodeJS.Signals): void {
  let descendants: number[] = []
  try {
    descendants = collectDescendantPids(rootPid, readProcessTable())
  } catch {
    // Best-effort teardown; kill the root at least.
  }
  for (const pid of descendants) {
    try {
      process.kill(pid, signal)
    } catch {
      // Already gone.
    }
  }
  try {
    process.kill(rootPid, signal)
  } catch {
    // Already gone.
  }
}

async function exitWithin(proc: Bun.Subprocess, ms: number): Promise<boolean> {
  return Promise.race([
    proc.exited.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms)),
  ])
}

// ── Run primitives ──────────────────────────────────────────────────────────

type VersionSample = { coldStartMs: number; versionMs: number; peakRssMb: number }
type TuiSample = { tuiFrameMs: number; peakRssMb: number; marker: ReadyMarker; markerTMs: number }

type Spawned = {
  proc: Bun.Subprocess
}

function spawn(target: Target, args: string[], sandbox: SandboxPaths): Spawned {
  const env = {
    ...target.env,
    HOME: sandbox.home,
    XDG_CONFIG_HOME: join(sandbox.root, "config"),
    XDG_DATA_HOME: join(sandbox.root, "data"),
    XDG_CACHE_HOME: join(sandbox.root, "cache"),
    XDG_STATE_HOME: join(sandbox.root, "state"),
    NOCOWBOY_DB: sandbox.db,
  }
  const proc = Bun.spawn(target.command(args), {
    cwd: target.cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  return { proc }
}

async function pump(
  stream: ReadableStream<Uint8Array>,
  onText: (text: string) => void,
  limit = 64 * 1024,
): Promise<void> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let consumed = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const text = decoder.decode(value, { stream: true })
      consumed += text.length
      if (consumed <= limit) onText(text)
    }
  } finally {
    reader.releaseLock()
  }
}

async function runVersion(target: Target): Promise<VersionSample> {
  const sandbox = prepareSandbox(target, "version")
  const started = performance.now()
  const { proc } = spawn(target, ["--version"], sandbox)
  const sampler = startSampler(proc.pid)
  let firstOutput: number | undefined
  let stdout = ""
  let stderr = ""
  const outTask = pump(proc.stdout as ReadableStream<Uint8Array>, (text) => {
    firstOutput ??= performance.now() - started
    stdout += text
  })
  const errTask = pump(proc.stderr as ReadableStream<Uint8Array>, (text) => {
    stderr += text
  })
  const code = await proc.exited
  await Promise.all([outTask, errTask])
  const coldStartMs = performance.now() - started
  const rss = sampler.stop()
  if (code !== 0) {
    throw new InfraError(`${target.id} --version exited ${code}: ${stderr.trim().slice(-500)}`)
  }
  if (!/^\s*\d+\.\d+\.\d+/.test(stdout)) {
    throw new InfraError(`${target.id} --version printed no version: ${JSON.stringify(stdout.slice(0, 200))}`)
  }
  if (firstOutput === undefined) throw new InfraError(`${target.id} --version printed nothing`)
  return { coldStartMs, versionMs: firstOutput, peakRssMb: rss.peakRssMb }
}

async function runTui(target: Target, timeoutMs: number): Promise<TuiSample> {
  const sandbox = prepareSandbox(target, "tui")
  const started = performance.now()
  const { proc } = spawn(target, [], sandbox)
  const sampler = startSampler(proc.pid)
  let marker: ReadyMarker | undefined
  let markerAt: number | undefined
  let stderrTail = ""
  let settled = false
  let settle!: (reason: "marker" | "exit" | "timeout") => void
  const done = new Promise<"marker" | "exit" | "timeout">((resolve) => {
    settle = (reason) => {
      if (settled) return
      settled = true
      resolve(reason)
    }
  })

  let tail = ""
  const onStderr = (text: string) => {
    stderrTail = (stderrTail + text).slice(-4096)
    const combined = tail + text
    const lines = combined.split("\n")
    tail = lines.pop() ?? ""
    for (const line of lines) {
      const parsed = parseReadyMarkerLine(line)
      if (!parsed || marker) continue
      marker = parsed
      markerAt = performance.now() - started
      settle("marker")
    }
  }

  const outTask = pump(proc.stdout as ReadableStream<Uint8Array>, () => {}, 0)
  const errTask = pump(proc.stderr as ReadableStream<Uint8Array>, onStderr)
  const exitTask = proc.exited.then((code) => {
    settle("exit")
    return code
  })
  const timer = setTimeout(() => settle("timeout"), timeoutMs)

  const reason = await done
  clearTimeout(timer)
  const rss = sampler.stop()

  if (!marker) {
    terminateTree(proc.pid, "SIGKILL")
    await exitWithin(proc, 1000)
    await Promise.allSettled([outTask, errTask, exitTask])
    const detail = stderrTail.trim().split("\n").slice(-5).join("\n")
    throw new InfraError(
      `${target.id} TUI did not emit ${READY_MARKER_PREFIX.trim()} (${reason}, ${Math.round(
        performance.now() - started,
      )}ms)\n${detail}`,
    )
  }

  terminateTree(proc.pid, "SIGTERM")
  if (!(await exitWithin(proc, 2000))) {
    terminateTree(proc.pid, "SIGKILL")
    await exitWithin(proc, 1000)
  }
  await Promise.allSettled([outTask, errTask, exitTask])

  return {
    tuiFrameMs: markerAt ?? performance.now() - started,
    peakRssMb: rss.peakRssMb,
    marker,
    markerTMs: marker.t_ms,
  }
}

// ── Benchmark ───────────────────────────────────────────────────────────────

type TargetRun = {
  id: TargetId
  label: string
  metrics: TargetMetrics
  versionRuns: VersionSample[]
  tuiRuns: TuiSample[]
  versionSandboxDbFiles: string[]
  versionSandbox?: string
}

function findDatabaseFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const files: string[] = []
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(db|sqlite|sqlite3)(-(wal|shm))?$/.test(entry.name)) files.push(relative(dir, full))
    }
  }
  walk(dir)
  return files
}

async function benchmark(target: Target, options: Options): Promise<TargetRun> {
  console.error(`[perf] ${target.label}: ${options.warmup} warmup + ${options.runs} measured runs (version + TUI)`)
  resetSandbox(join(target.sandbox, "tui"))

  for (let index = 0; index < options.warmup; index++) {
    await runVersion(target)
    await runTui(target, options.timeoutMs)
  }

  const versionRuns: VersionSample[] = []
  for (let index = 0; index < options.runs; index++) {
    versionRuns.push(await runVersion(target))
  }
  const versionSandbox = join(target.sandbox, "version")
  const versionSandboxDbFiles = findDatabaseFiles(versionSandbox)
  if (versionSandboxDbFiles.length > 0) {
    throw new InfraError(
      `${target.id} --version created database file(s) in a pristine sandbox: ${versionSandboxDbFiles.join(", ")}. ` +
        "The lazy registry path is booting storage; fix the entrypoint instead of accepting the regression.",
    )
  }

  const tuiRuns: TuiSample[] = []
  for (let index = 0; index < options.runs; index++) {
    tuiRuns.push(await runTui(target, options.timeoutMs))
  }

  const metrics: TargetMetrics = {
    coldStartMs: aggregate(versionRuns.map((run) => run.coldStartMs)),
    versionMs: aggregate(versionRuns.map((run) => run.versionMs)),
    tuiFrameMs: aggregate(tuiRuns.map((run) => run.tuiFrameMs)),
    rssMb: aggregate(tuiRuns.map((run) => run.peakRssMb)),
  }
  return {
    id: target.id,
    label: target.label,
    metrics,
    versionRuns,
    tuiRuns,
    versionSandboxDbFiles,
    versionSandbox: relative(ROOT, versionSandbox),
  }
}

// ── Output ──────────────────────────────────────────────────────────────────

function metricValue(metric: MetricName, value: number): string {
  return metric === "rssMb" ? `${value.toFixed(1)} MB` : `${value.toFixed(0)} ms`
}

function printSummary(runs: TargetRun[], thresholds: Record<string, Partial<Record<MetricName, number>>>, failures: string[]): void {
  const header = ["target", "metric", "median", "p95", "threshold", "status"]
  const rows = runs.flatMap((run) =>
    METRIC_NAMES.map((metric) => {
      const threshold = thresholds[run.id]?.[metric]
      const failed = failures.some((failure) => failure.startsWith(`${run.id} ${metric} `))
      return [
        run.id,
        metric,
        metricValue(metric, run.metrics[metric].median),
        metricValue(metric, run.metrics[metric].p95),
        threshold === undefined ? "-" : metricValue(metric, threshold),
        failed ? "FAIL" : threshold === undefined ? "-" : "ok",
      ]
    }),
  )
  const widths = header.map((_, column) => Math.max(header[column]!.length, ...rows.map((row) => row[column]!.length)))
  const line = (row: string[]) => row.map((cell, column) => cell.padEnd(widths[column]!)).join("  ")
  console.error("")
  console.error(line(header))
  console.error(line(header.map((_, column) => "-".repeat(widths[column]!))))
  for (const row of rows) console.error(line(row))
  console.error("")
}

function readBaseline(): BaselineFile {
  if (!existsSync(BASELINE_PATH)) {
    throw new InfraError(
      `baseline missing at ${relative(ROOT, BASELINE_PATH)}. Record one on this runner: bun run scripts/perf-check.ts --update-baseline`,
    )
  }
  try {
    return JSON.parse(readFileSync(BASELINE_PATH, "utf-8")) as BaselineFile
  } catch (error) {
    throw new InfraError(`baseline is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function main(): Promise<void> {
  let options: Options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(2)
  }

  const runner = runnerIdentity()
  let baseline: BaselineFile | undefined
  if (options.mode === "check") {
    baseline = readBaseline()
    if (!options.allowRunnerMismatch && !runnerMatches(baseline, runner)) {
      throw new InfraError(
        `baseline runner mismatch.\n  baseline: ${baseline.runner.platform}/${baseline.runner.arch} ${baseline.runner.cpu}\n` +
          `  current:  ${runner.platform}/${runner.arch} ${runner.cpu}\n` +
          "Record a baseline on this runner (--update-baseline) or pass --allow-runner-mismatch.",
      )
    }
  }

  const targets = startTargets(options)
  if (targets.length === 0) throw new InfraError("no targets selected")

  mkdirSync(ARTIFACTS_DIR, { recursive: true })
  const runs: TargetRun[] = []
  for (const target of targets) runs.push(await benchmark(target, options))

  const thresholds: Record<string, Partial<Record<MetricName, number>>> = {}
  for (const run of runs) {
    thresholds[run.id] =
      options.mode === "update" ? deriveThresholds(run.metrics, DEFAULT_HEADROOM) : (baseline?.targets[run.id]?.thresholds ?? {})
  }

  const current = { targets: Object.fromEntries(runs.map((run) => [run.id, { metrics: run.metrics }])) }
  let failures: string[] = []
  let ok = true
  if (options.mode === "update") {
    const payload: BaselineFile = {
      schemaVersion: 1,
      measuredAt: new Date().toISOString(),
      runner,
      protocol: {
        runs: options.runs,
        warmup: options.warmup,
        targets: targets.map((target) => target.id),
        readyMarker: READY_MARKER_PREFIX.trim(),
      },
      headroom: DEFAULT_HEADROOM,
      targets: Object.fromEntries(
        runs.map((run) => [run.id, { metrics: run.metrics, thresholds: thresholds[run.id]! }]),
      ),
    }
    writeFileSync(BASELINE_PATH, JSON.stringify(payload, null, 2) + "\n", "utf-8")
    console.error(`[perf] baseline written to ${relative(ROOT, BASELINE_PATH)}`)
  } else {
    if (!baseline) throw new InfraError("baseline required for --check")
    const gateFailures = compareToBaseline(baseline, current)
    failures = gateFailures.map((failure) =>
      failure.kind === "missing"
        ? `${failure.target} ${failure.metric} missing`
        : `${failure.target} ${failure.metric} ${failure.actual} > ${failure.threshold}`,
    )
    ok = failures.length === 0
  }

  printSummary(runs, thresholds, failures)

  console.log(
    "PERF_RESULT " +
      JSON.stringify({
        schemaVersion: 1,
        mode: options.mode,
        ok,
        runner,
        protocol: {
          runs: options.runs,
          warmup: options.warmup,
          targets: targets.map((target) => target.id),
          readyMarker: READY_MARKER_PREFIX.trim(),
        },
        headroom: DEFAULT_HEADROOM,
        targets: Object.fromEntries(
          runs.map((run) => [
            run.id,
            {
              label: run.label,
              metrics: run.metrics,
              thresholds: thresholds[run.id],
              versionSandbox: run.versionSandbox,
              versionSandboxDbFiles: run.versionSandboxDbFiles,
              tuiMarkers: run.tuiRuns.map((sample) => ({ t_ms: sample.marker.t_ms, frame_id: sample.marker.frame_id, wall_ms: Math.round(sample.tuiFrameMs) })),
            },
          ]),
        ),
        failures,
        baseline: relative(ROOT, BASELINE_PATH),
      }),
  )

  if (options.mode === "update") process.exit(0)
  process.exit(ok ? 0 : 1)
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`[perf] FAILED: ${message}`)
  console.log(
    "PERF_RESULT " +
      JSON.stringify({
        schemaVersion: 1,
        ok: false,
        error: message,
        kind: error instanceof InfraError ? "infrastructure" : "unexpected",
      }),
  )
  process.exit(2)
})
