//
// nocowboy_change — one worker session per roadmap item worktree.
//
// Incident 2026-11-06: an interrupted DS-17 worker was re-dispatched from
// scratch nine times. Every retry was a fresh context that re-read the project
// and re-ran the heavy gates, which is most of the token burn in a long run.
// The protocol already says "resume the SAME worker with task_id"; the model
// forgot. This module makes the rule deterministic: the task tool records the
// session it created for a worktree, and a later fresh `worker` call for the
// same worktree resumes that session instead of creating another one.
//
// The mapping lives under `.nocowboy/worktrees/.sessions/` (the worktrees
// directory is git-excluded), never inside the worktree, so it cannot dirty a
// stage or block `finish`.
//
import fs from "node:fs"
import path from "node:path"

const WORKTREE_ROOT = path.join(".nocowboy", "worktrees")

/** The roadmap item a subagent directory belongs to, when it is a task worktree. */
export function worktreeItemId(directory: string, projectRoot: string): string | undefined {
  const relative = path.relative(projectRoot, directory).replace(/\\/g, "/")
  const match = /^\.nocowboy\/worktrees\/([^/]+)$/.exec(relative)
  return match?.[1]
}

function stateDir(projectRoot: string): string {
  return path.join(projectRoot, WORKTREE_ROOT, ".sessions")
}

function safeItem(item: string): string {
  return item.replace(/[^A-Za-z0-9._-]/g, "_")
}

function safeAgent(agent: string): string {
  return agent.replace(/[^A-Za-z0-9._-]/g, "_")
}

function stateFile(projectRoot: string, item: string, agent: string): string {
  return path.join(stateDir(projectRoot), `${safeItem(item)}.${safeAgent(agent)}.id`)
}

/**
 * Should a fresh `worker` call reuse the session recorded for its worktree?
 *
 * An explicit `task_id` always wins (the caller asked for a specific session);
 * a record is only a fallback, and only when it resolves to a live child of the
 * current parent. Pure so the rule is testable without a session store.
 */
export function shouldResumeRecorded(input: {
  explicitTaskID?: string
  recordedID?: string
  found: boolean
  parentMatches?: boolean
}): boolean {
  return resumeDecision({ ...input, worktree: true }) === "resume"
}

/**
 * The session recorded for this item AND agent. Keyed by agent on purpose: a
 * worker retry must resume the worker, and a re-review must resume the
 * reviewer — never graft one agent's context onto the other.
 */
export function readWorkerSession(projectRoot: string, item: string, agent: string): string | undefined {
  try {
    const value = fs.readFileSync(stateFile(projectRoot, item, agent), "utf8").trim()
    return value.length > 0 ? value : undefined
  } catch {
    return undefined
  }
}

/** Remember the session for an item and agent, so a retry resumes it. */
export function recordWorkerSession(projectRoot: string, item: string, agent: string, sessionID: string): void {
  try {
    fs.mkdirSync(stateDir(projectRoot), { recursive: true })
    fs.writeFileSync(stateFile(projectRoot, item, agent), `${sessionID}\n`, "utf8")
  } catch {
    // Best-effort: a missing mapping degrades to the old fresh-worker behaviour,
    // it must never fail the task itself.
  }
}

/**
 * The item worktree recorded for a subagent session, if any.
 *
 * `recordWorkerSession` maps (item, agent) -> session; this is the reverse. A
 * resume names only a `task_id` (the watchdog cancels a stalled worker and the
 * conductor retries it), and a leased run must not let the resumed writer land
 * in the trunk. The record file is `<item>.<agent>.id`, so the item is the
 * basename without those two suffixes.
 *
 * Only real item worktrees resolve. `__trunk__` and `__dir__/...` records have
 * no worktree to place a resume in, and guessing one would be worse than
 * reporting that the directory must be passed explicitly.
 */
export function directoryForSession(projectRoot: string, sessionID: string): string | undefined {
  const wanted = sessionID.trim()
  if (!wanted) return undefined
  const dir = stateDir(projectRoot)
  let entries: string[]
  try {
    entries = fs.readdirSync(dir)
  } catch {
    return undefined
  }
  for (const entry of entries) {
    if (!entry.endsWith(".id")) continue
    let recorded: string
    try {
      recorded = fs.readFileSync(path.join(dir, entry), "utf8").trim()
    } catch {
      continue
    }
    if (recorded !== wanted) continue
    const key = entry.slice(0, -".id".length)
    const dot = key.lastIndexOf(".")
    if (dot <= 0) return undefined
    const item = key.slice(0, dot)
    // Only a plain item name can name a worktree; a traversal segment or a
    // non-item key would resolve somewhere else on disk.
    if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(item)) return undefined
    if (item === "__trunk__" || item.startsWith("__dir__")) return undefined
    return path.join(projectRoot, WORKTREE_ROOT, item)
  }
  return undefined
}

/**
 * The resume key for ANY task directory.
 *
 * A roadmap worktree gets its item id (existing behaviour). Every other task
 * directory — most importantly the trunk, where audit repairs used to run —
 * gets a stable key too, so an interrupted subagent can be resumed instead of
 * re-dispatched from scratch (2026-11-06: seven fresh budget workers, zero
 * commits). The key is stable across descriptions on purpose: the conductor
 * renames the same retry every time.
 */
export function resumeItemId(directory: string, projectRoot: string): string | undefined {
  const item = worktreeItemId(directory, projectRoot)
  if (item) return item
  const relative = path.relative(path.resolve(projectRoot), path.resolve(directory)).replace(/\\/g, "/")
  if (relative === "" || relative === ".") return "__trunk__"
  if (relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) return undefined
  return `__dir__/${relative}`
}

/** Durable state of the last subagent run recorded for an item/agent. */
export type TaskRecordState = "running" | "completed" | "interrupted"

export interface TaskRecord {
  state: TaskRecordState
  /** Interrupted runs in a row. Reset to 0 by a completed run. */
  attempts: number
}

/** A worker may be resumed this many times after interruptions, then the harness stops. */
export const MAX_TASK_ATTEMPTS = 3

export type ResumeDecision = "resume" | "create" | "exhausted"

/**
 * Deterministic resume policy.
 *
 * - worktree: one worker per item until the worktree is cleared — always resume
 *   (a completed run is followed by review/fix in the same worker).
 * - any other directory: resume only an INTERRUPTED run. A completed run means
 *   the previous task finished, so a new call is a new task; a running record
 *   means a parallel task is in flight and must not be hijacked.
 * - the attempt budget turns a retry loop into a terminal escalation.
 */
export function resumeDecision(input: {
  explicitTaskID?: string
  recordedID?: string
  found: boolean
  parentMatches?: boolean
  worktree: boolean
  record?: TaskRecord
  maxAttempts?: number
}): ResumeDecision {
  if (input.explicitTaskID) return "create"
  if (!input.recordedID) return "create"
  if (!input.found) return "create"
  if (input.parentMatches !== true) return "create"
  const max = input.maxAttempts ?? MAX_TASK_ATTEMPTS
  if (input.worktree) {
    if (input.record?.state === "running") return "create"
    if (input.record?.state === "interrupted" && input.record.attempts >= max) return "exhausted"
    return "resume"
  }
  if (!input.record) return "create"
  if (input.record.state === "completed") return "create"
  if (input.record.state === "running") return "create"
  if (input.record.attempts >= max) return "exhausted"
  return "resume"
}

function recordFile(projectRoot: string, item: string, agent: string): string {
  return path.join(stateDir(projectRoot), `${safeItem(item)}.${safeAgent(agent)}.record`)
}

/** Read the durable state of the last run; a corrupt/missing file means "no record". */
export function readTaskRecord(projectRoot: string, item: string, agent: string): TaskRecord | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(recordFile(projectRoot, item, agent), "utf8")) as Record<string, unknown>
    const state = parsed.state
    if (state !== "running" && state !== "completed" && state !== "interrupted") return undefined
    const attempts =
      typeof parsed.attempts === "number" && Number.isFinite(parsed.attempts)
        ? Math.max(0, Math.trunc(parsed.attempts))
        : 0
    return { state, attempts }
  } catch {
    return undefined
  }
}

/** Persist the outcome of a run. Best-effort: never fails the task itself. */
export function writeTaskRecord(projectRoot: string, item: string, agent: string, record: TaskRecord): void {
  try {
    fs.mkdirSync(stateDir(projectRoot), { recursive: true })
    fs.writeFileSync(recordFile(projectRoot, item, agent), `${JSON.stringify(record)}\n`, "utf8")
  } catch {
    // Best-effort, same reason as recordWorkerSession.
  }
}

export function clearTaskRecord(projectRoot: string, item: string, agent: string): void {
  try {
    fs.rmSync(recordFile(projectRoot, item, agent), { force: true })
  } catch {
    // Best-effort.
  }
}

/** A task whose recorded retry budget is spent; the harness must stop starting new work. */
export interface ExhaustedTask {
  item: string
  agent: string
  attempts: number
  max: number
}

/**
 * Items whose recorded subagent run is `interrupted` and has used its whole
 * retry budget.
 *
 * A stuck review is not "waiting": the item cannot reach a verdict or a merge
 * until that agent is resumed by hand, so a roadmap run must treat it as a
 * first-class blocker and start no new item beside it. The harness computes
 * this itself (durable records, not model prose) so the blocker survives a
 * restart and cannot be silently rediscovered as "nothing is in progress".
 */
/**
 * The record after one attempt ends.
 *
 * A parent abort (a TUI restart, `/stop`) is not a failed attempt: the human
 * ended it. Counting it burned the retry budget in three restarts and left four
 * healthy items `interrupted/3` — "exhausted" — which made the pool claim no new
 * work beside them (PM4 2026-11-13). A real failure (the subagent's own error or
 * timeout) still increments, so the 2026-11-06 re-dispatch loop stays capped.
 *
 * Pure on purpose: both tool finalizers call it, and the budget math is the part
 * that must never drift between the foreground and background paths.
 */
export function nextTaskRecord(exitOk: boolean, parentAborted: boolean, record?: TaskRecord): TaskRecord {
  if (exitOk) return { state: "completed", attempts: 0 }
  if (parentAborted) return { state: "interrupted", attempts: record?.attempts ?? 0 }
  return {
    state: "interrupted",
    attempts: (record?.state === "interrupted" ? record.attempts : 0) + 1,
  }
}

/**
 * Whether an unsuccessful run is exempt from the attempt budget as a *parent*
 * abort (the human ended it, so the budget must NOT be spent).
 *
 * ADR-027: a stall-watchdog cancellation is a REAL failed attempt even when the
 * parent signal is also aborted — the item produced no verdict, and counting it
 * is what bounds the conductor's re-dispatch loop (PM4 2026-11-14: a reviewer
 * cancelled every ~6 minutes looped for hours because the trip was classified as
 * a parent abort and the budget never advanced).
 */
export function parentAbortExempts(parentAborted: boolean, watchdogTripped: boolean): boolean {
  return parentAborted && !watchdogTripped
}

/**
 * Give every exhausted item a fresh attempt budget.
 *
 * A roadmap arm is a human decision ("run it again"). Carrying an `exhausted`
 * record across runs is what left four healthy PM4 items stuck on 2026-11-13:
 * the records were `interrupted/3` from before the restart, so the conductor
 * refused to dispatch them and the pool claimed nothing beside them. Resetting
 * the counter keeps the record (the interruption is still visible) and lets the
 * next attempt prove itself.
 */
export function resetExhaustedTaskRecords(projectRoot: string): string[] {
  const dir = stateDir(projectRoot)
  let files: string[]
  try {
    files = fs.readdirSync(dir).filter((name) => name.endsWith(".record"))
  } catch {
    return []
  }
  const reset: string[] = []
  for (const file of files) {
    const full = path.join(dir, file)
    try {
      const parsed = JSON.parse(fs.readFileSync(full, "utf8")) as { state?: unknown; attempts?: unknown }
      if (parsed.state !== "interrupted") continue
      const attempts = typeof parsed.attempts === "number" && Number.isFinite(parsed.attempts) ? parsed.attempts : 0
      if (attempts < MAX_TASK_ATTEMPTS) continue
      // `<item>.<agent>.record`; an item id may contain dots, the agent cannot.
      const name = file.slice(0, -".record".length)
      const item = name.slice(0, name.lastIndexOf("."))
      fs.writeFileSync(full, JSON.stringify({ state: "interrupted", attempts: 0 }) + "\n", "utf8")
      reset.push(item)
    } catch {
      // Unreadable/corrupt record: leave it alone; it cannot name a budget.
    }
  }
  return reset
}

export function exhaustedTasks(
  projectRoot: string,
  items: readonly string[],
  agents: readonly string[] = ["reviewer", "worker"],
): ExhaustedTask[] {
  const found: ExhaustedTask[] = []
  for (const item of items) {
    for (const agent of agents) {
      const record = readTaskRecord(projectRoot, item, agent)
      if (!record || record.state !== "interrupted") continue
      if (record.attempts < MAX_TASK_ATTEMPTS) continue
      found.push({ item, agent, attempts: record.attempts, max: MAX_TASK_ATTEMPTS })
    }
  }
  return found
}

function approvalFile(projectRoot: string, item: string): string {
  return path.join(stateDir(projectRoot), `${safeItem(item)}.approved`)
}

/** The conductor recorded a reviewer PASS for this item. */
export function hasApproval(projectRoot: string, item: string): boolean {
  try {
    return fs.readFileSync(approvalFile(projectRoot, item), "utf8").trim() === "approved"
  } catch {
    return false
  }
}

/** Record that the reviewer passed; the harness will finish the stage. */
export function recordApproval(projectRoot: string, item: string): void {
  try {
    fs.mkdirSync(stateDir(projectRoot), { recursive: true })
    fs.writeFileSync(approvalFile(projectRoot, item), "approved\n", "utf8")
  } catch {
    // Best-effort: without the marker the conductor falls back to finish.
  }
}

export function clearApproval(projectRoot: string, item: string): void {
  try {
    fs.rmSync(approvalFile(projectRoot, item), { force: true })
  } catch {
    // Best-effort.
  }
}

/** Forget the worker when its worktree is finished or discarded. */
export function clearWorkerSession(projectRoot: string, item: string): void {
  try {
    const dir = stateDir(projectRoot)
    const prefix = `${safeItem(item)}.`
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith(prefix) && (name.endsWith(".id") || name.endsWith(".record"))) {
        fs.rmSync(path.join(dir, name), { force: true })
      }
    }
  } catch {
    // Best-effort, same reason as recordWorkerSession.
  }
}
