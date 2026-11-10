/**
 * Per-instance resume state.
 *
 * The harness launcher restarts a killed TUI as `nocowboy --continue`, and
 * `--continue` used to mean "the most recently updated root session" (the sort
 * at `app.tsx`). With two tabs that is one shared answer: after a restart both
 * tabs reattach to whichever session moved last, and one tab silently takes over
 * the other's work.
 *
 * This module keeps the *instance's* answer instead: the active session id is
 * written on every switch, so the file is already current when SIGTERM lands,
 * and `flush()` re-writes it from the signal handler for the case where the TUI
 * never got to render the switch. The launcher prefers `--session <id>` over
 * `--continue`, and `--continue` itself prefers this file over the global sort.
 *
 * Best effort by design: a failed write must never break a session, and a
 * missing/corrupt file must degrade to the old behaviour.
 */
import fs from "fs"
import path from "path"
import { Global } from "@nocowboy/core/global"

export const LAST_SESSION_FILE = path.join(Global.Path.state, "last-session")

let current: string | undefined

export function file(): string {
  return LAST_SESSION_FILE
}

export function write(sessionID: string, target = LAST_SESSION_FILE): void {
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, `${sessionID}\n`, "utf8")
  } catch {
    // Resume is a convenience; losing it must not fail the session.
  }
}

export function read(target = LAST_SESSION_FILE): string | undefined {
  try {
    const value = fs.readFileSync(target, "utf8").trim()
    return value.length > 0 ? value : undefined
  } catch {
    return undefined
  }
}

/** Records the active session in memory and on disk. */
export function remember(sessionID: string | undefined, target = LAST_SESSION_FILE): void {
  if (!sessionID) return
  current = sessionID
  write(sessionID, target)
}

/** Re-writes the remembered session. Called from the signal handler. */
export function flush(target = LAST_SESSION_FILE): void {
  if (current) write(current, target)
}

export function currentSession(): string | undefined {
  return current
}

/**
 * Chooses which session `--continue` resumes.
 *
 * Precedence: the remembered id when it still exists as a root session, then
 * the most recently updated root session (the old behaviour). A remembered id
 * that was deleted, archived away or is a child cannot hijack the resume.
 */
export function pickResumeSession(input: {
  sessions: readonly { id: string; parentID?: string; time: { updated: number } }[]
  lastSession?: string
}): string | undefined {
  const roots = input.sessions.filter((session) => session.parentID === undefined)
  if (input.lastSession) {
    const remembered = roots.find((session) => session.id === input.lastSession)
    if (remembered) return remembered.id
  }
  return roots.toSorted((a, b) => b.time.updated - a.time.updated)[0]?.id
}

export const LastSession = {
  file,
  write,
  read,
  remember,
  flush,
  currentSession,
  pickResumeSession,
}
