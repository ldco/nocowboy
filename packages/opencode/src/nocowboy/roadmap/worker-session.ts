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
  if (input.explicitTaskID) return false
  if (!input.recordedID) return false
  if (!input.found) return false
  return input.parentMatches === true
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
      if (name.startsWith(prefix) && name.endsWith(".id")) fs.rmSync(path.join(dir, name), { force: true })
    }
  } catch {
    // Best-effort, same reason as recordWorkerSession.
  }
}
