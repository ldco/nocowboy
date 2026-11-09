import fs from "node:fs/promises"
import path from "node:path"
import { FIXTURES_ROOT } from "./fixtures"
import { HARNESSES, harnessById } from "./harnesses"
import { renderReport } from "./report"
import { DRY_RUN_LABEL, NEGATIVE_CONTROL_LABEL, negativeControlTasks, runMocked } from "./runner"
import { assertValidRun, buildResultSet, parseResultSet } from "./schema"
import { BENCH_TASKS, validateFixtures, validateTasks } from "./tasks"
import type { RunResult } from "./types"

export const DEFAULT_REPORT_DATE = "2026-11-09"
export const REPO_ROOT = path.resolve(import.meta.dir, "..", "..")

const DATE = /^\d{4}-\d{2}-\d{2}$/

export interface CliIO {
  out: (text: string) => void
  err: (text: string) => void
}

const DEFAULT_IO: CliIO = {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
}

export function cliPaths(date: string, root: string = REPO_ROOT): { json: string; md: string } {
  return {
    json: path.join(root, "docs", "analysis", `harness-benchmark-${date}.json`),
    md: path.join(root, "docs", "analysis", `harness-benchmark-${date}.md`),
  }
}

/** The one command that reproduces the published run and report. */
export function reproductionCommand(date: string): string {
  return `bun run scripts/bench/cli.ts --dry-run --date ${date}`
}

interface Options {
  date?: string
  json?: string
  md?: string
  recorded: string[]
  check: boolean
  list: boolean
  help: boolean
  dryRun: boolean
  error?: string
}

export function parseArgs(argv: readonly string[]): Options {
  const options: Options = { recorded: [], check: false, list: false, help: false, dryRun: false }
  const take = (index: number, flag: string): string | undefined => {
    const value = argv[index + 1]
    if (value === undefined || value.startsWith("--")) {
      options.error = `${flag} needs a value`
      return undefined
    }
    return value
  }

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    switch (arg) {
      case "--dry-run":
        options.dryRun = true
        break
      case "--check":
        options.check = true
        break
      case "--list":
        options.list = true
        break
      case "--help":
      case "-h":
        options.help = true
        break
      case "--date":
        options.date = take(index, "--date")
        if (options.date !== undefined) index++
        break
      case "--json":
        options.json = take(index, "--json")
        if (options.json !== undefined) index++
        break
      case "--md":
        options.md = take(index, "--md")
        if (options.md !== undefined) index++
        break
      case "--recorded": {
        const value = take(index, "--recorded")
        if (value !== undefined) {
          options.recorded.push(value)
          index++
        }
        break
      }
      default:
        options.error = `unknown argument "${arg}"`
    }
  }
  return options
}

export function usage(): string {
  return [
    "Usage: bun run scripts/bench/cli.ts [options]",
    "",
    "  --dry-run                run the fixture task set with a mocked agent (default action)",
    "  --date <YYYY-MM-DD>      report date (default " + DEFAULT_REPORT_DATE + ")",
    "  --json <path>            raw result JSON path (default docs/analysis/harness-benchmark-<date>.json)",
    "  --md <path>              report markdown path (default docs/analysis/harness-benchmark-<date>.md)",
    "  --recorded <path>        merge a human-recorded result file (repeatable)",
    "  --check                  verify the committed report against its raw data",
    "  --list                   print the task set and the harness matrix without running anything",
    "  -h, --help               show this help",
    "",
    "The runner has no provider execution path: live harness results enter through --recorded files.",
  ].join("\n")
}

export async function runBenchCli(argv: readonly string[], io: CliIO = DEFAULT_IO): Promise<number> {
  const options = parseArgs(argv)
  if (options.error) {
    io.err(`bench: ${options.error}`)
    io.err(usage())
    return 2
  }
  if (options.help) {
    io.out(usage())
    return 0
  }

  try {
    if (options.list) return list(io)
    if (options.date !== undefined && !DATE.test(options.date)) {
      io.err(`bench: --date must be YYYY-MM-DD, got "${options.date}"`)
      return 2
    }
    const date = options.date ?? DEFAULT_REPORT_DATE
    const defaults = cliPaths(date)
    const paths = { json: options.json ?? defaults.json, md: options.md ?? defaults.md }
    return options.check ? await check(date, paths, io) : await generate(date, paths, options.recorded, io)
  } catch (error) {
    io.err(`bench: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

async function generate(
  date: string,
  paths: { json: string; md: string },
  recorded: readonly string[],
  io: CliIO,
): Promise<number> {
  const taskErrors = validateTasks()
  if (taskErrors.length > 0) throw new Error(`task set is invalid:\n- ${taskErrors.join("\n- ")}`)

  const fixtureErrors = await validateFixtures(FIXTURES_ROOT)
  if (fixtureErrors.length > 0) throw new Error(`fixtures are invalid:\n- ${fixtureErrors.join("\n- ")}`)

  const harnessVersion = await workspaceVersion(REPO_ROOT)
  const dryRun = await runMocked({ label: DRY_RUN_LABEL, harnessVersion })
  const dryFailures = dryRun.tasks.filter((task) => task.status !== "pass")
  if (dryFailures.length > 0) {
    throw new Error(
      `dry run failed (${dryFailures.map((task) => task.taskId).join(", ")}); fix the fixture reference solutions before publishing`,
    )
  }

  const control = await runMocked({
    label: NEGATIVE_CONTROL_LABEL,
    control: true,
    overlay: "broken",
    harnessVersion,
    tasks: negativeControlTasks(),
  })
  if (!control.tasks.some((task) => task.status === "fail")) {
    throw new Error("the negative control passed; the grader cannot detect a wrong patch, so a passing run would be meaningless")
  }

  const recordedRuns: RunResult[] = []
  for (const file of recorded) recordedRuns.push(await loadRecordedRun(file))

  const set = buildResultSet({
    date,
    command: reproductionCommand(date),
    generatedAt: new Date().toISOString(),
    runs: [dryRun, control, ...recordedRuns],
  })

  await fs.mkdir(path.dirname(paths.json), { recursive: true })
  await fs.mkdir(path.dirname(paths.md), { recursive: true })
  await fs.writeFile(paths.json, `${JSON.stringify(set, null, 2)}\n`, "utf8")
  await fs.writeFile(paths.md, renderReport(set), "utf8")

  const measured = set.matrix.filter((row) => row.status === "measured").length
  io.out(`bench: wrote ${paths.json}`)
  io.out(`bench: wrote ${paths.md}`)
  io.out(`bench: payload sha256 ${set.payloadSha256}`)
  io.out(`bench: ${set.matrix.length} harnesses in the matrix, ${measured} measured, ${set.failures.length} failed task(s) published`)
  return 0
}

async function check(date: string, paths: { json: string; md: string }, io: CliIO): Promise<number> {
  const raw = await fs.readFile(paths.json, "utf8")
  const set = parseResultSet(raw)
  const problems: string[] = []

  if (set.date !== date) problems.push(`raw data is dated ${set.date}, expected ${date}`)

  const rendered = renderReport(set)
  const current = await fs.readFile(paths.md, "utf8")
  if (current !== rendered) {
    problems.push(`${paths.md} does not match its raw data; regenerate with "${reproductionCommand(set.date)}"`)
  }

  for (const row of set.matrix) {
    if (row.status === "unavailable" && !row.reason?.trim()) problems.push(`matrix row ${row.id} is unavailable without a reason`)
  }

  if (problems.length > 0) {
    for (const problem of problems) io.err(`bench: ${problem}`)
    return 1
  }

  io.out(`bench: ${paths.md} matches ${paths.json} (payload sha256 ${set.payloadSha256})`)
  return 0
}

function list(io: CliIO): number {
  io.out("Task set:")
  for (const task of BENCH_TASKS) {
    io.out(
      `- ${task.id} (${task.kind}) fixture=${task.fixture} model=${task.model.id} snapshot=${task.model.snapshot} temperature=${task.sampling.temperature} maxOutputTokens=${task.sampling.maxOutputTokens} maxTurns=${task.sampling.maxTurns} timeoutMs=${task.sampling.timeoutMs}`,
    )
  }
  io.out("")
  io.out("Harness matrix (no result files are in this checkout):")
  for (const harness of HARNESSES) {
    io.out(`- ${harness.name}: locally executable=${harness.availableHere ? "yes" : "no"}; ${harness.reason}`)
  }
  return 0
}

/**
 * A recorded file is the only way a real harness result enters the report. It
 * must say who recorded it, when and how, and must resolve the model snapshot;
 * anything less is refused rather than published as `measured`.
 */
export async function loadRecordedRun(file: string): Promise<RunResult> {
  const raw = await fs.readFile(file, "utf8")
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`${file}: not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (parsed === null || typeof parsed !== "object") throw new Error(`${file}: a recorded result must be an object`)
  const run = parsed as RunResult
  if (run.provenance !== "manual-recorded") {
    throw new Error(`${file}: a recorded file must declare provenance "manual-recorded" (got "${String(run.provenance)}")`)
  }
  if (!harnessById(run.harness)) {
    throw new Error(`${file}: harness "${String(run.harness)}" is not in the matrix`)
  }
  assertValidRun(run)
  return run
}

/** The exact workspace version recorded as the harness version of a mocked run. */
async function workspaceVersion(root: string): Promise<string> {
  try {
    const raw = await fs.readFile(path.join(root, "packages", "opencode", "package.json"), "utf8")
    const parsed = JSON.parse(raw) as { version?: string }
    const version = typeof parsed.version === "string" ? parsed.version.trim() : ""
    return version || "unknown"
  } catch {
    return "unknown"
  }
}
