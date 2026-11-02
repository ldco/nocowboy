import path from "node:path"
import { Cause, Effect } from "effect"
import { Global } from "@nocowboy/core/global"
import { parseCron, nextCron } from "./cron"
import { defaultRunner, type RunResult, type Runner } from "./runner"
import {
  MAX_RUNS,
  ScheduleError,
  errorText,
  listTasks,
  newRunID,
  newTaskID,
  readTask,
  trimOutput,
  withTaskLock,
  writeTask,
  type CommandKind,
  type ScheduleRun,
  type ScheduleTask,
  type TaskKind,
} from "./store"

export { ScheduleError, type ScheduleTask, type ScheduleRun, type RunStatus, type TaskStatus } from "./store"
export { parseCron, nextCron, CronError } from "./cron"
export { parseDuration, parseInstant, DurationError } from "./duration"
export type { RunResult, Runner } from "./runner"
export { goalCommand, selfCommand } from "./runner"

const CANCELLED_EXIT = 130

export type AddInput = {
  /** One-shot delay in milliseconds. Exactly one of `inMs`, `at`, `cron` is required. */
  inMs?: number
  /** One-shot absolute instant (epoch ms). */
  at?: number
  /** Recurring cron expression. */
  cron?: string
  commandKind: CommandKind
  command: string
  title?: string
  cwd?: string
  timeoutMs?: number
  maxTurns?: number
}

export type SchedulerOptions = {
  /** Data directory that holds `tasks/` and `locks/` — one dir = one scheduler. */
  root?: string
  /** Injected clock; tests drive due times without sleeping. */
  now?: () => number
  runner?: Runner
  /**
   * Runs one claimed task. Defaults to the direct process runner. The TUI/loop
   * supplies an adapter over BackgroundJob so scheduled runs appear in the
   * same background-job list as delegated tasks.
   */
  executor?: Executor
}

export type Executor = (
  task: ScheduleTask,
  run: ScheduleRun,
  ctx: { root: string; runner: Runner; signal: AbortSignal },
) => Effect.Effect<RunResult>

export type Fired = {
  taskID: string
  runID: string
  status: ScheduleTask["lastStatus"]
  exitCode?: number
}

export type TickResult = {
  now: number
  fired: Fired[]
}

export function defaultRoot(): string {
  return process.env.NOCOWBOY_SCHEDULE_DIR ?? path.join(Global.Path.data, "schedule")
}

function resolve(input: SchedulerOptions) {
  return {
    root: input.root ?? defaultRoot(),
    now: input.now ?? (() => Date.now()),
    runner: input.runner ?? defaultRunner,
    executor: input.executor,
  }
}

function clock(input: SchedulerOptions): number {
  return (input.now ?? (() => Date.now()))()
}

/** Create a task; validates the schedule and the command up front. */
export async function add(input: AddInput, options: SchedulerOptions = {}): Promise<ScheduleTask> {
  const root = options.root ?? defaultRoot()
  const now = clock(options)
  const command = input.command.trim()
  if (!command) throw new ScheduleError("a scheduled task needs a non-empty goal or command")

  const specs = [input.inMs !== undefined, input.at !== undefined, input.cron !== undefined].filter(Boolean).length
  if (specs !== 1) throw new ScheduleError("pick exactly one schedule: --in <duration>, --at <instant>, or --cron <expression>")

  let kind: TaskKind
  let nextRunAt: number
  let at: number | undefined
  let cron: string | undefined
  if (input.cron !== undefined) {
    kind = "cron"
    cron = input.cron.trim()
    // Parsing now surfaces a bad expression as an honest CLI error instead of
    // a task that can never fire.
    parseCron(cron)
    const next = nextCron(cron, now)
    if (next === undefined) throw new ScheduleError(`cron expression "${cron}" never matches`)
    nextRunAt = next
  } else {
    kind = "delay"
    at = input.at ?? now + input.inMs!
    if (!Number.isFinite(at)) throw new ScheduleError("scheduled instant is not a finite timestamp")
    if (at <= now) throw new ScheduleError(`scheduled time ${new Date(at).toISOString()} is in the past`)
    nextRunAt = at
  }

  if (input.timeoutMs !== undefined && (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0)) {
    throw new ScheduleError("--timeout must be a positive duration")
  }

  const task: ScheduleTask = {
    version: 1,
    id: newTaskID(),
    kind,
    commandKind: input.commandKind,
    command,
    ...(input.title ? { title: input.title } : {}),
    ...(input.cwd ? { cwd: path.resolve(input.cwd) } : {}),
    ...(cron ? { cron } : {}),
    ...(at !== undefined ? { at } : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.maxTurns !== undefined ? { maxTurns: input.maxTurns } : {}),
    nextRunAt,
    status: "active",
    createdAt: now,
    runs: [],
  }
  await writeTask(root, task)
  return task
}

export function list(options: SchedulerOptions = {}): Promise<ScheduleTask[]> {
  return listTasks(options.root ?? defaultRoot())
}

export function get(id: string, options: SchedulerOptions = {}): Promise<ScheduleTask | undefined> {
  return readTask(options.root ?? defaultRoot(), id)
}

/**
 * Durably cancel a task. The tombstone is written under the same cross-process
 * lock the tick uses, so a second process either sees the cancellation or has
 * already claimed — never both. A task cancelled before it fires cannot
 * resurrect: there is no in-memory "disabled" flag to lose.
 */
export async function cancel(id: string, options: SchedulerOptions = {}): Promise<ScheduleTask> {
  const root = options.root ?? defaultRoot()
  const now = clock(options)
  const task = await withTaskLock(root, async () => {
    const current = await readTask(root, id)
    if (!current) throw new ScheduleError(`no schedule "${id}"`)
    if (current.status === "cancelled") return current
    const next: ScheduleTask = {
      ...current,
      status: "cancelled",
      cancelledAt: now,
      nextRunAt: undefined,
      lastStatus: current.lastStatus === "running" ? "cancelled" : current.lastStatus,
    }
    await writeTask(root, next)
    return next
  })
  // Stop a run that is already in flight (if any). The durable tombstone above
  // is what prevents a future fire in another process.
  for (const stop of activeCancels.get(id) ?? []) stop()
  return task
}

/** Alias used by the CLI/TUI: removing a schedule leaves a durable cancelled tombstone. */
export const remove = cancel

function isDue(task: ScheduleTask, now: number): boolean {
  return task.status === "active" && task.nextRunAt !== undefined && task.nextRunAt <= now
}

type Claim = { task: ScheduleTask; run: ScheduleRun; controller: AbortController; release: () => void }

/**
 * Atomically claim every due task. This is the exactly-once primitive: the
 * read-modify-write of `nextRunAt` (or the switch to `completed`) happens
 * inside one cross-process lock, so two processes racing on the same data dir
 * cannot both observe the same due instant.
 */
async function claimDue(root: string, now: number): Promise<Claim[]> {
  return withTaskLock(root, async () => {
    const tasks = await listTasks(root)
    const claims: Claim[] = []
    for (const task of tasks) {
      if (!isDue(task, now)) continue
      const run: ScheduleRun = { id: newRunID(), firedAt: now, status: "running" }
      // Register the abort hook while still holding the lock: a `cancel` that
      // lands after this claim but before the process starts finds the hook and
      // stops the run instead of racing it.
      const controller = new AbortController()
      const next = task.kind === "cron" ? nextCron(task.cron!, now) : undefined
      const updated: ScheduleTask = {
        ...task,
        lastRunAt: now,
        lastStatus: "running",
        nextRunAt: next,
        status: next === undefined ? "completed" : "active",
        runs: [...task.runs, run].slice(-MAX_RUNS),
      }
      await writeTask(root, updated)
      // Registered while the lock is still held: `cancel` needs the same lock,
      // so it either aborts this claim or sees the tombstone — never neither.
      const release = registerCancel(task.id, () => controller.abort())
      claims.push({ task: updated, run, controller, release })
    }
    return claims
  })
}

async function finishRun(root: string, taskID: string, runID: string, result: RunResult, now: number): Promise<void> {
  const status: ScheduleRun["status"] = result.cancelled
    ? "cancelled"
    : result.exitCode === 0
      ? "completed"
      : "error"
  await withTaskLock(root, async () => {
    const task = await readTask(root, taskID)
    if (!task) return
    const runs = task.runs.map((run) =>
      run.id === runID
        ? {
            ...run,
            status,
            finishedAt: now,
            exitCode: result.exitCode,
            ...(trimOutput(result.output) !== undefined ? { output: trimOutput(result.output) } : {}),
            ...(result.error !== undefined ? { error: trimOutput(result.error) } : {}),
          }
        : run,
    )
    await writeTask(root, {
      ...task,
      lastStatus: status,
      lastExitCode: result.exitCode,
      lastFinishedAt: now,
      runs,
    })
  })
}

/**
 * Cancellation hooks for claimed runs. A cancelled task's tombstone is durable;
 * this map only stops an already-started process. `schedule cancel` from the TUI
 * runs in a different Effect/fiber than the job, so the hook is the bridge.
 */
const activeCancels = new Map<string, Set<() => void>>()

function registerCancel(taskID: string, stop: () => void): () => void {
  const set = activeCancels.get(taskID) ?? new Set()
  set.add(stop)
  activeCancels.set(taskID, set)
  return () => {
    set.delete(stop)
    if (set.size === 0) activeCancels.delete(taskID)
  }
}

/** Direct process execution — no Effect services required. */
function directExecutor(ctx: { runner: Runner }): Executor {
  return (task, _run, execution) => Effect.promise(() => ctx.runner(task, execution.signal))
}

function execute(
  claim: Claim,
  root: string,
  runner: Runner,
  executor: Executor | undefined,
  now: () => number,
): Effect.Effect<Fired> {
  return Effect.gen(function* () {
    const runTask = executor ?? directExecutor({ runner })
    // An executor defect must still leave a durable terminal record, otherwise
    // the schedule shows "running" forever.
    const result = yield* runTask(claim.task, claim.run, {
      root,
      runner,
      signal: claim.controller.signal,
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.succeed(
          Cause.hasInterruptsOnly(cause)
            ? ({ exitCode: CANCELLED_EXIT, cancelled: true, error: "cancelled" } satisfies RunResult)
            : ({ exitCode: 1, error: errorText(Cause.squash(cause)) } satisfies RunResult),
        ),
      ),
      Effect.ensuring(Effect.sync(claim.release)),
    )
    yield* Effect.promise(() => finishRun(root, claim.task.id, claim.run.id, result, now()))
    return {
      taskID: claim.task.id,
      runID: claim.run.id,
      status: result.cancelled ? "cancelled" : result.exitCode === 0 ? "completed" : "error",
      exitCode: result.exitCode,
    }
  })
}

/** Run one scheduler tick. Pure orchestration over an injected clock and runner. */
export function tickEffect(options: SchedulerOptions = {}): Effect.Effect<TickResult> {
  const cfg = resolve(options)
  return Effect.gen(function* () {
    const now = cfg.now()
    const claims = yield* Effect.promise(() => claimDue(cfg.root, now))
    const fired = yield* Effect.forEach(
      claims,
      (claim) => execute(claim, cfg.root, cfg.runner, cfg.executor, cfg.now),
      { concurrency: "unbounded" },
    )
    return { now, fired }
  })
}

/** Promise wrapper used by the CLI and tests. */
export function tick(options: SchedulerOptions = {}): Promise<TickResult> {
  return Effect.runPromise(tickEffect(options))
}

/** One line per task for the CLI and `/schedule list`. */
export function formatTask(task: ScheduleTask): string {
  const schedule = task.kind === "cron" ? task.cron! : formatISO(task.at!)
  const next = task.status === "active" ? formatISO(task.nextRunAt) : "-"
  const status =
    task.status === "cancelled"
      ? "cancelled"
      : task.lastStatus === "running"
        ? "running"
        : task.status
  const command = `${task.commandKind}: ${task.command}`.replace(/\s+/g, " ").slice(0, 60)
  const last = task.lastStatus ?? "-"
  const exit = task.lastExitCode === undefined ? "-" : String(task.lastExitCode)
  return [
    task.id,
    task.kind,
    schedule,
    next,
    status,
    last,
    exit,
    command,
  ].join("  ")
}

export function formatList(tasks: ScheduleTask[]): string {
  if (tasks.length === 0) return "No scheduled tasks. Add one with `nocowboy schedule add --in 10m --goal \"...\"` or /schedule add."
  const header = ["ID", "KIND", "SCHEDULE", "NEXT", "STATUS", "LAST", "EXIT", "COMMAND"].join("  ")
  return [header, ...tasks.map((task) => formatTask(task))].join("\n")
}

function formatISO(value: number | undefined): string {
  return value === undefined ? "-" : new Date(value).toISOString()
}
