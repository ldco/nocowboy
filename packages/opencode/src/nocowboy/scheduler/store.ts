import path from "node:path"
import { randomUUID } from "node:crypto"
import { readdir } from "node:fs/promises"
import { Flock } from "@nocowboy/core/util/flock"
import { Filesystem } from "@/util/filesystem"

export const TASK_VERSION = 1
/** Keep the durable task file bounded — the last N runs are enough to audit a schedule. */
export const MAX_RUNS = 20
const MAX_OUTPUT = 4_000

export type TaskKind = "delay" | "cron"
export type CommandKind = "goal" | "shell"
export type TaskStatus = "active" | "completed" | "cancelled"
export type RunStatus = "running" | "completed" | "error" | "cancelled"

export type ScheduleRun = {
  id: string
  firedAt: number
  finishedAt?: number
  status: RunStatus
  /** Preserved from the background run: 0 success, non-zero failure, 130 cancelled. */
  exitCode?: number
  output?: string
  error?: string
}

export type ScheduleTask = {
  version: number
  id: string
  kind: TaskKind
  commandKind: CommandKind
  command: string
  title?: string
  cwd?: string
  /** Cron expression for `kind: "cron"`. */
  cron?: string
  /** One-shot fire time (epoch ms) for `kind: "delay"`. */
  at?: number
  /** Next instant the scheduler may claim this task. */
  nextRunAt?: number
  /** Optional wall-clock limit for a shell command or goal run. */
  timeoutMs?: number
  /** Optional turn budget forwarded to a goal run. */
  maxTurns?: number
  status: TaskStatus
  createdAt: number
  cancelledAt?: number
  lastRunAt?: number
  lastFinishedAt?: number
  lastStatus?: RunStatus
  lastExitCode?: number
  runs: ScheduleRun[]
}

export class ScheduleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ScheduleError"
  }
}

export function taskDir(root: string): string {
  return path.join(root, "tasks")
}

export function lockDir(root: string): string {
  return path.join(root, "locks")
}

export function taskFile(root: string, id: string): string {
  return path.join(taskDir(root), `${id}.json`)
}

function validID(id: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(id)
}

/** Serialize every read-modify-write of a task file across processes on one data dir. */
export function withTaskLock<T>(root: string, fn: () => Promise<T>): Promise<T> {
  return Flock.withLock(`scheduler:${path.resolve(root)}`, fn, {
    dir: lockDir(root),
    timeoutMs: 10_000,
    staleMs: 30_000,
    baseDelayMs: 5,
    maxDelayMs: 100,
  })
}

export async function readTask(root: string, id: string): Promise<ScheduleTask | undefined> {
  if (!validID(id)) throw new ScheduleError(`invalid schedule id "${id}"`)
  const file = taskFile(root, id)
  try {
    const raw = await Filesystem.readJson<ScheduleTask>(file)
    return normalize(raw, file)
  } catch (err) {
    if (isNotFound(err)) return undefined
    if (err instanceof ScheduleError) throw err
    throw new ScheduleError(`unreadable schedule ${id}: ${errorText(err)}`)
  }
}

export async function writeTask(root: string, task: ScheduleTask): Promise<void> {
  await Filesystem.writeJson(taskFile(root, task.id), task)
}

export async function listTasks(root: string): Promise<ScheduleTask[]> {
  let entries: string[]
  try {
    entries = await readdir(taskDir(root))
  } catch (err) {
    if (isNotFound(err)) return []
    throw new ScheduleError(`cannot read schedule directory: ${errorText(err)}`)
  }
  const tasks: ScheduleTask[] = []
  for (const entry of entries.sort()) {
    if (!entry.endsWith(".json")) continue
    const task = await readTask(root, entry.slice(0, -".json".length))
    if (task) tasks.push(task)
  }
  return tasks
}

export function newTaskID(): string {
  return `sch_${randomUUID()}`
}

export function newRunID(): string {
  return `run_${randomUUID()}`
}

export function trimOutput(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  return value.length > MAX_OUTPUT ? `${value.slice(0, MAX_OUTPUT)}\n…(truncated)` : value
}

function normalize(raw: ScheduleTask, file: string): ScheduleTask {
  if (!raw || typeof raw !== "object" || raw.version !== TASK_VERSION) {
    throw new ScheduleError(`${file} is not a version ${TASK_VERSION} schedule record`)
  }
  if (typeof raw.id !== "string" || typeof raw.command !== "string" || typeof raw.status !== "string") {
    throw new ScheduleError(`${file} is missing required fields`)
  }
  return {
    ...raw,
    runs: Array.isArray(raw.runs) ? raw.runs.slice(-MAX_RUNS) : [],
  }
}

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code?: string }).code === "ENOENT"
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
