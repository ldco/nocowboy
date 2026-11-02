import { Process } from "@/util/process"
import type { ScheduleTask } from "./store"

export type RunResult = {
  exitCode: number
  output?: string
  error?: string
  cancelled?: boolean
}

export type Runner = (task: ScheduleTask, signal: AbortSignal) => Promise<RunResult>

const CANCELLED_EXIT = 130
const MISSING_EXIT = 127

function tail(value: Buffer | undefined): string | undefined {
  if (!value) return undefined
  const text = value.toString().trim()
  return text.length > 0 ? text : undefined
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The command line that re-invokes this NoCowboy build. A source checkout runs
 * through bun + the entry script; a compiled binary runs itself. Tests and
 * embeddings can override it with NOCOWBOY_SCHEDULE_CLI.
 */
export function selfCommand(): string[] {
  const override = process.env.NOCOWBOY_SCHEDULE_CLI
  if (override) return override.split(/\s+/).filter(Boolean)
  const script = process.argv[1]
  if (script && /\.(ts|js|mjs|cjs)$/.test(script)) return [process.execPath, ...process.execArgv, script]
  return [process.execPath]
}

/** Build the argv for a scheduled goal. This is the headless autopilot runner. */
export function goalCommand(task: ScheduleTask): string[] {
  const args = [...selfCommand(), "run", "--autopilot", task.command]
  if (task.maxTurns !== undefined) args.push("--max-turns", String(task.maxTurns))
  return args
}

async function run(argv: string[], options: { cwd?: string; shell?: boolean; signal: AbortSignal; timeout?: number }) {
  if (options.signal.aborted) return { exitCode: CANCELLED_EXIT, cancelled: true } satisfies RunResult
  try {
    const result = await Process.run(argv, {
      cwd: options.cwd,
      shell: options.shell,
      abort: options.signal,
      timeout: options.timeout,
      nothrow: true,
    })
    if (options.signal.aborted) {
      return { exitCode: CANCELLED_EXIT, cancelled: true, output: tail(result.stdout), error: "cancelled" }
    }
    return {
      exitCode: result.code,
      output: tail(result.stdout),
      error: result.code === 0 ? undefined : tail(result.stderr) ?? `exit code ${result.code}`,
    }
  } catch (err) {
    if (options.signal.aborted) return { exitCode: CANCELLED_EXIT, cancelled: true, error: "cancelled" }
    return { exitCode: MISSING_EXIT, error: message(err) }
  }
}

/**
 * Execute a scheduled task.
 *
 * A shell command keeps its real exit code. A goal invokes the existing
 * headless autopilot runner (`nocowboy run --autopilot <goal>`), so unattended
 * goal work uses the same conductor and review loop as a human-started run.
 * A missing binary never becomes a silent success: it is recorded as 127 with
 * the spawn error in the run record.
 */
export function runTask(task: ScheduleTask, signal: AbortSignal): Promise<RunResult> {
  if (task.commandKind === "goal") {
    return run(goalCommand(task), { cwd: task.cwd, signal, timeout: task.timeoutMs })
  }
  return run([task.command], { cwd: task.cwd, shell: true, signal, timeout: task.timeoutMs })
}

export const defaultRunner: Runner = (task, signal) => runTask(task, signal)
