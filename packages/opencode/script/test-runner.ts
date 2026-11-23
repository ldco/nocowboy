// kilocode_change - new file
//
// Custom test runner that executes each test file in its own isolated process.
// Prevents cross-contamination between test files by ensuring separate PIDs,
// temp directories, in-memory databases, and environment state.

import os from "os"
import { signalProcessTree } from "../src/nocowboy/process-tree"
import path from "path"
import fs from "fs/promises"
import { acquireLock, sweep } from "./test-tmp-sweep"
import { createOutput } from "./test-output"
import {
  cleanWorkingTree,
  provedLine,
  readFullSuiteProof,
  shouldReuseFullSuiteProof,
  shouldWriteFullSuiteProof,
  writeFullSuiteProof,
} from "../src/nocowboy/test-discipline"

const root = path.resolve(import.meta.dir, "..")
const argv = process.argv.slice(2)

// ---------------------------------------------------------------------------
// Help
// ---------------------------------------------------------------------------

if (argv.includes("--help") || argv.includes("-h")) {
  console.log(
    [
      "",
      "Usage: bun run script/test-runner.ts [options] [patterns...]",
      "",
      "Runs test files in isolated parallel processes to prevent cross-contamination.",
      "",
      "Options:",
      "  --ci                 Enable JUnit XML output to .artifacts/unit/junit.xml",
      "  --concurrency <N>    Max parallel processes (default: min(4, CPU count))",
      "  --timeout <ms>       Per-test timeout passed to bun test (default: 60000)",
      "  --file-timeout <ms>  Per-file process timeout (default: 120000)",
      "  --retries <N>        Extra attempts for failing files (default: 1)",
      "  --log <file>         Mirror every progress line to a file (survives a buffered pipe)",
      "  --bail               Stop on first failure",
      "  --allow-concurrent   Run even while another test run holds the lock",
      "  --verbose            Show full output for every file",
      "  --force              Re-run the full suite and re-arm its proof (ADR-033)",
      "  -h, --help           Show this help",
      "",
      "Environment:",
      "  NOCOWBOY_TEST_NO_CACHE=1  Run the full suite and neither read nor store its proof",
      "",
      "Positional:",
      "  [patterns...]        Filter test files by substring match",
      "",
    ].join("\n"),
  )
  process.exit(0)
}

// ---------------------------------------------------------------------------
// CLI parsing
// ---------------------------------------------------------------------------

function opt(name: string, fallback: number) {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && i + 1 < argv.length ? Number(argv[i + 1]) || fallback : fallback
}

function optString(name: string): string | undefined {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined
}

const ci = argv.includes("--ci")
const bail = argv.includes("--bail")
const verbose = argv.includes("--verbose")
const force = argv.includes("--force")
// Cap concurrency at 4 even on bigger runners: the bottleneck is shared
// resources (ports, global filesystem like ~/.local/share/kilo), not CPU.
// Eight parallel processes was triggering port/FS races, not going faster.
const concurrency = opt("concurrency", Math.min(4, os.cpus().length))
// These are safety ceilings for a stuck test, not a sleep budget: a healthy
// file finishes in seconds. Overrides like `--timeout 180000` only hide a hang;
// pass a pattern to narrow the run instead.
const timeout = opt("timeout", 60_000)
const deadline = opt("file-timeout", 120_000)
const retries = opt("retries", 1)

const valued = new Set(["--concurrency", "--timeout", "--file-timeout", "--retries", "--log"])
const patterns = argv.filter((arg, i) => {
  if (arg.startsWith("-")) return false
  if (i > 0 && valued.has(argv[i - 1])) return false
  return true
})

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

// Every line goes out immediately and, with `--log`, into a file. A buffered
// pipe used to make a two-minute-per-file run look like a hang: the reader saw
// nothing until the process exited and had no way to tell progress from a stall.
const logFile = optString("log")
if (logFile) {
  await fs.mkdir(path.dirname(path.resolve(logFile)), { recursive: true }).catch(() => {})
  await fs.writeFile(logFile, "").catch(() => {})
}
const out = createOutput({
  terminal: (text) => Bun.write(Bun.stdout, text),
  append: logFile ? (text) => fs.appendFile(logFile, text) : undefined,
})
const emit = (text: string) => out.line(text)

// ---------------------------------------------------------------------------
// Colors
// ---------------------------------------------------------------------------

const tty = !!process.stdout.isTTY
const green = (s: string) => (tty ? `\x1b[32m${s}\x1b[0m` : s)
const red = (s: string) => (tty ? `\x1b[31m${s}\x1b[0m` : s)
const yellow = (s: string) => (tty ? `\x1b[33m${s}\x1b[0m` : s)
const dim = (s: string) => (tty ? `\x1b[2m${s}\x1b[0m` : s)
const bold = (s: string) => (tty ? `\x1b[1m${s}\x1b[0m` : s)

// ---------------------------------------------------------------------------
// File discovery
// ---------------------------------------------------------------------------

const glob = new Bun.Glob("**/*.test.{ts,tsx}")
const all = (await Array.fromAsync(glob.scan({ cwd: path.join(root, "test") }))).sort()

export const skipped = new Set([
  // Upstream browser OAuth integration tests bind the fixed callback port and
  // race with other parallel OAuth tests in CI.
  "mcp/oauth-browser.test.ts",
])

const matched =
  patterns.length > 0 ? all.filter((f) => patterns.some((p) => f.includes(p) || path.join("test", f).includes(p))) : all
const files = patterns.length > 0 ? matched : matched.filter((f) => !skipped.has(f)) // kilocode_change

if (files.length === 0) {
  emit("No test files found")
  process.exit(0)
}

// ADR-033: a full run on an unchanged, clean tree is a milestone already proved.
// Serve the proof instead of paying minutes for a verdict that cannot differ.
// A targeted run, CI, --force and a dirty tree always execute the suite.
const clean = patterns.length === 0 && !ci && !force ? cleanWorkingTree(root) : false
const proof = clean ? readFullSuiteProof(root) : undefined
if (shouldReuseFullSuiteProof({ patterns, ci, force, env: process.env, clean, proof })) {
  emit(provedLine(proof?.at))
  await out.flush()
  process.exit(0)
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type Result = {
  file: string
  passed: boolean
  code: number
  stdout: string
  stderr: string
  duration: number
  timedout: boolean
  attempts: number
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

const xmldir = ci ? path.join(os.tmpdir(), `opencode-junit-${process.pid}`) : ""
if (ci) await fs.mkdir(xmldir, { recursive: true })

const counter = { done: 0 }
const pad = String(files.length).length

// Reclaim what previous runs leaked. A file killed at its deadline never runs its
// finalizers, so its temp tree outlives the process; without this sweep those
// trees accumulate forever (1602 dirs / 469 MB in 22 h on one host).
// Age-based removal is skipped while another runner holds the lock, because its
// oldest directories are still in use.
// A second full run on the same machine only doubles contention: 4 cores run 4
// files at a time, so two runners make both slower and neither completes sooner.
// Refuse loudly instead of queuing silently. `--allow-concurrent` opts out.
const lock = await acquireLock()
const allowConcurrent = argv.includes("--allow-concurrent")
if (!lock.ok && !allowConcurrent) {
  emit(`another test run is already in progress (pid ${lock.pid})`)
  emit("pass --allow-concurrent to run anyway")
  await out.flush()
  process.exit(75)
}

const swept = await sweep({ staleMs: Math.max(deadline * 2, 600_000) })
emit(
  `sweep: removed ${bold(String(swept.removed))} stale dirs, kept ${bold(String(swept.kept))} live` +
    (swept.skipped ? dim(` (age-based skipped: runner #${swept.lock} is live)`) : "") +
    "\n",
)

// ---------------------------------------------------------------------------
// Run a single test file
// ---------------------------------------------------------------------------

const active = new Set<number>()
const stopActive = (signal: NodeJS.Signals) => {
  for (const pid of active) signalProcessTree(pid, signal)
}
let stopping = false
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(sig, () => {
    if (stopping) return
    stopping = true
    stopActive("SIGTERM")
    setTimeout(() => {
      stopActive("SIGKILL")
      process.exit(1)
    }, 400)
  })
}
process.on("exit", () => {
  lock.releaseSync()
  stopActive("SIGKILL")
})

async function run(file: string): Promise<Result> {
  const target = path.join("test", file)
  const cmd = ["bun", "test", target, "--preload", "./test/preload.ts", "--conditions=browser", "--timeout", String(timeout)]

  if (ci) {
    const name = file.replace(/[/\\]/g, "_") + ".xml"
    cmd.push("--reporter=junit", `--reporter-outfile=${path.join(xmldir, name)}`)
  }

  const start = performance.now()
  const killed = { value: false }

  const proc = Bun.spawn(cmd, {
    cwd: root,
    // Tell preload this is the isolated runner, not a raw `bun test` directory
    // run (raw runs share workers and use a 5s default timeout).
    // A background runner may inherit TERM=dumb while the PTY child is
    // xterm-256color; icon selection then differs between the test process and
    // the rendered frame. Pin the same capable terminal for the test process.
    env: { ...process.env, NOCOWBOY_TEST_RUNNER: "1", TERM: "xterm-256color" },
    // Own process group: a test that leaks a server/PTY cannot keep the pipe
    // open forever, and the whole group can be reaped when the file finishes.
    detached: process.platform !== "win32",
    stdout: "pipe",
    stderr: "pipe",
  })
  const pid = proc.pid
  if (pid) active.add(pid)

  // Start reading immediately, but do not await the pipes before the process
  // exits: a leaked descendant inherits them and the read would never end.
  const stdout = new Response(proc.stdout).text()
  const stderr = new Response(proc.stderr).text()

  const timer = setTimeout(() => {
    killed.value = true
    if (pid) signalProcessTree(pid, "SIGTERM")
    setTimeout(() => {
      if (pid) signalProcessTree(pid, "SIGKILL")
    }, 400)
  }, deadline)

  const code = await proc.exited
  clearTimeout(timer)
  // Reap the group and any descendants that kept stdout/stderr open.
  if (pid) signalProcessTree(pid, "SIGKILL")
  const [out, err] = await Promise.all([stdout, stderr])
  if (pid) active.delete(pid)

  return {
    file,
    passed: code === 0,
    code,
    stdout: out,
    stderr: err,
    duration: performance.now() - start,
    timedout: killed.value,
    attempts: 1,
  }
}

// ---------------------------------------------------------------------------
// Report a single result
// ---------------------------------------------------------------------------

function report(result: Result) {
  counter.done++
  const idx = String(counter.done).padStart(pad)
  const secs = (result.duration / 1000).toFixed(1)
  const tries = result.attempts > 1 ? dim(` [attempt ${result.attempts}/${retries + 1}]`) : ""

  if (result.timedout) {
    emit(
      `[${idx}/${files.length}] ${red("TIME")} ${result.file} ${dim(`(${secs}s - exceeded ${deadline / 1000}s)`)}${tries}`,
    )
    return
  }

  if (!result.passed) {
    emit(`[${idx}/${files.length}] ${red("FAIL")} ${result.file} ${dim(`(${secs}s)`)}${tries}`)
    if (verbose && result.stderr.trim()) emit(result.stderr)
    if (verbose && result.stdout.trim()) emit(result.stdout)
    return
  }

  if (result.attempts > 1) {
    emit(`[${idx}/${files.length}] ${yellow("FLAKY")} ${result.file} ${dim(`(${secs}s)`)}${tries}`)
    if (verbose && result.stdout.trim()) emit(dim(result.stdout))
    return
  }

  emit(`[${idx}/${files.length}] ${green("PASS")} ${result.file} ${dim(`(${secs}s)`)}`)
  if (verbose && result.stdout.trim()) emit(dim(result.stdout))
}

// ---------------------------------------------------------------------------
// Parallel execution
// ---------------------------------------------------------------------------

emit(`\nRunning ${bold(String(files.length))} test files with concurrency ${bold(String(concurrency))}\n`)

const start = performance.now()
const results: Result[] = []
const stopped = { value: false }

async function runWithRetries(file: string): Promise<Result> {
  let result = await run(file)
  // Retry failing files up to `retries` extra times. Bugs still fail on every
  // attempt; contention-based flakes (port races, slow FS, slow spawn) recover.
  // Preserve the last attempt's stdout/stderr/duration so a truly broken file
  // still shows a useful diagnostic.
  while (!result.passed && result.attempts <= retries && !stopped.value) {
    const retry = await run(file)
    retry.attempts = result.attempts + 1
    result = retry
  }
  return result
}

// A full TUI boot spawns the app and a server. Concurrent server/PTY files hold
// the same global resources long enough that the boot can block for a minute.
// PTY boots are serial and first; everything else keeps the parallel pool.
const serial = files.filter((file) => /(^|\/)cli\/tui\/tui-headless\.test\.ts$/.test(file))
const queue = files.filter((file) => !serial.includes(file))
if (serial.length > 0) emit(dim(`Serial pre-phase: ${serial.join(", ")}`))
for (const file of serial) {
  if (stopped.value) break
  const result = await runWithRetries(file)
  results.push(result)
  report(result)
  if (bail && !result.passed) stopped.value = true
}

const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
  while (queue.length > 0 && !stopped.value) {
    const file = queue.shift()!
    const result = await runWithRetries(file)
    results.push(result)
    report(result)
    if (bail && !result.passed) stopped.value = true
  }
})

await Promise.all(workers)

// A file killed with SIGKILL never runs its finalizers, so one tree can still
// appear after the start-of-run sweep. Sweep once more: the run must end with a
// clean temp dir instead of carrying debris into the next run.
const leftover = await sweep({ staleMs: Math.max(deadline * 2, 600_000), force: true })
if (leftover.removed > 0) emit(dim(`final sweep: removed ${leftover.removed} leftover dirs`))

const elapsed = (performance.now() - start) / 1000

// ---------------------------------------------------------------------------
// Failure details
// ---------------------------------------------------------------------------

const failures = results.filter((r) => !r.passed).sort((a, b) => a.file.localeCompare(b.file))
// Set here as well as at the end: a crash in the reporting block below must not
// turn a red run green.
process.exitCode = failures.length > 0 ? 1 : 0

// ADR-033: only a clean, green, full run is a proof. Re-check the tree now:
// a test that wrote into the working tree must not be cached.
if (
  shouldWriteFullSuiteProof({ patterns, ci, failures: failures.length, clean: cleanWorkingTree(root), env: process.env })
) {
  writeFullSuiteProof(root)
}

if (failures.length > 0 && !verbose) {
  emit(`\n${bold(red("--- FAILURES ---"))}\n`)
  for (const f of failures) {
    const tag = f.timedout ? " (TIMED OUT)" : ""
    emit(`${bold(red(f.file))}${tag}:`)
    const output = (f.stderr || f.stdout).trim()
    if (output)
      emit(
        output
          .split("\n")
          .map((l) => "  " + l)
          .join("\n"),
      )
    emit("")
  }
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

const passed = results.filter((r) => r.passed).length
const flaky = results.filter((r) => r.passed && r.attempts > 1)

emit(
  `\n${bold(String(results.length))} files | ` +
    `${green(passed + " passed")} | ` +
    `${failures.length > 0 ? red(failures.length + " failed") : failures.length + " failed"} | ` +
    `${flaky.length > 0 ? yellow(flaky.length + " flaky") : flaky.length + " flaky"} | ` +
    `${elapsed.toFixed(1)}s\n`,
)

if (flaky.length > 0) {
  const sorted = flaky.slice().sort((a, b) => a.file.localeCompare(b.file))

  emit(`${bold(yellow("--- FLAKY (passed on retry) ---"))}\n`)
  for (const r of sorted) {
    emit(`  ${yellow(r.file)} ${dim(`(passed on attempt ${r.attempts}/${retries + 1})`)}`)
  }
  emit("")

  // Surface flakies to the GitHub Actions UI so reviewers don't have to scan
  // the raw log. Annotations show up on the PR; the step summary is visible at
  // the bottom of the job page and in the workflow summary email.
  if (process.env.GITHUB_ACTIONS === "true") {
    for (const r of sorted) {
      const repo = `packages/opencode/test/${r.file}`
      emit(`::warning file=${repo},title=Flaky test file::passed on attempt ${r.attempts} of ${retries + 1}`)
    }

    const summary = process.env.GITHUB_STEP_SUMMARY
    if (summary) {
      const md = [
        "### ⚠️ Flaky test files (passed on retry)",
        "",
        `${sorted.length} file${sorted.length === 1 ? "" : "s"} needed more than one attempt to pass.`,
        "",
        "| File | Attempts |",
        "|---|---|",
        ...sorted.map((r) => `| \`${r.file}\` | ${r.attempts}/${retries + 1} |`),
        "",
      ].join("\n")
      await fs.appendFile(summary, md + "\n")
    }
  }
}

// ---------------------------------------------------------------------------
// JUnit XML merge (CI mode)
// ---------------------------------------------------------------------------

if (ci) {
  await merge()
  await fs.rm(xmldir, { recursive: true, force: true }).catch((err) => {
    emit(`cleanup failed: ${String(err)}`)
  })
}

// The log file is the record that survives a buffered pipe; do not exit before
// every queued line reached it. The exit code is set as soon as the verdict is
// known (not only at the final `process.exit`): a run that ends by itself must
// still report failure, or a red suite exits 0 and every gate reading it lies.
process.exitCode = failures.length > 0 ? 1 : 0
await out.flush()
process.exit(process.exitCode)

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function merge() {
  const dir = path.join(root, ".artifacts", "unit")
  await fs.mkdir(dir, { recursive: true })

  const suites: string[] = []
  const counts = { tests: 0, failures: 0, errors: 0 }

  for (const file of files) {
    const name = file.replace(/[/\\]/g, "_") + ".xml"
    const fpath = path.join(xmldir, name)
    const found = await Bun.file(fpath).exists()

    if (found) {
      const content = await Bun.file(fpath).text()
      const extracted = extract(content)
      if (extracted) {
        suites.push(extracted)
        // Counts come from the outer <testsuites ...> root attributes, not from
        // regex-scanning the inner content, so nested <testsuite> blocks (bun
        // emits one per `describe`) don't get double-counted.
        const root = content.match(/<testsuites\b([^>]*)>/)
        if (root) {
          counts.tests += attr(root[1], "tests")
          counts.failures += attr(root[1], "failures")
          counts.errors += attr(root[1], "errors")
        }
        continue
      }
    }

    // No valid XML produced - generate synthetic entry for failed files
    const result = results.find((r) => r.file === file)
    if (!result || result.passed) continue

    const secs = (result.duration / 1000).toFixed(3)
    const msg = result.timedout
      ? `Test file timed out after ${deadline / 1000}s`
      : `Test process exited with code ${result.code}`
    const detail = esc((result.stderr || result.stdout || msg).slice(0, 10000))

    suites.push(
      `  <testsuite name="${esc(file)}" tests="1" failures="1" errors="0" time="${secs}">\n` +
        `    <testcase name="${esc(file)}" classname="${esc(file)}" time="${secs}">\n` +
        `      <failure message="${esc(msg)}">${detail}</failure>\n` +
        `    </testcase>\n` +
        `  </testsuite>`,
    )
    counts.tests++
    counts.failures++
  }

  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites tests="${counts.tests}" failures="${counts.failures}" errors="${counts.errors}" time="${elapsed.toFixed(3)}">`,
    ...suites,
    "</testsuites>",
    "",
  ].join("\n")

  await Bun.write(path.join(dir, "junit.xml"), body)
}

// Grab everything between the outer <testsuites ...> and </testsuites> of a
// per-file JUnit XML. Preserves nested <testsuite> blocks verbatim — the
// previous hand-rolled walker matched the first </testsuite> it found, which
// closed an inner suite and left the outer one dangling in the merged output.
function extract(content: string): string {
  const open = content.match(/<testsuites\b[^>]*>/)
  if (!open) return ""
  const start = open.index! + open[0].length
  const end = content.lastIndexOf("</testsuites>")
  if (end === -1 || end <= start) return ""
  return content.slice(start, end).trim()
}

function attr(attrs: string, name: string): number {
  const m = attrs.match(new RegExp(`\\b${name}="(\\d+)"`))
  return m ? Number(m[1]) : 0
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}
