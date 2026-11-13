/**
 * Project-level memory of completion-audit attempts.
 *
 * Why this exists: the goal file is per session, and a resumed roadmap writes a
 * fresh goal. The no-progress guard therefore had no memory across that
 * boundary, so the same 43-feature completion sweep started from zero on every
 * resume. PM4 2026-11-13 proved the cost: 17 attempts, 0 promotions, 2 h 03 min.
 * The attempt record is the durable fact the guard needs — keyed by project
 * root, not by session.
 *
 * The record is observability plus protection, never a reason to fail an audit:
 * an unreadable store degrades to "no attempts" and the audit runs.
 */
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Global } from "@nocowboy/core/global"
import * as Log from "@nocowboy/core/util/log"
import type { AuditMode } from "@/nocowboy/roadmap/audit-scope"

const log = Log.create({ service: "roadmap.audit-attempts" })

/** How many attempts are kept per project. The guard only reads the latest. */
export const ATTEMPT_RING = 10

/**
 * The fields the no-progress guard needs. `Goal.audit` is assignable to it, so
 * the case "recorded in this session only" keeps working unchanged.
 */
export type AuditLast = {
  head: string
  done: number
  ok: boolean
  at?: number
  interrupted?: boolean
  interruptedReason?: string
  interruptedStreak?: number
  partial?: boolean
  mode?: AuditMode
}

/** One attempt as it is persisted on disk. */
export type AuditAttempt = AuditLast & {
  at: number
  command?: string
  /** Features promoted / returned / still pending after this attempt. */
  promoted?: number
  returned?: number
  remaining?: number
  scopeSize?: number
  durationMs?: number
  buildId?: string
  /** A P1 escalation was already recorded for this exact state. */
  escalated?: boolean
}

/** The durable identity of an attempt: a state is audited once per mode. */
export type AuditState = { head: string; done: number; mode?: AuditMode }

export function auditAttemptsDir(): string {
  return process.env["NOCOWBOY_AUDIT_ATTEMPTS_DIR"] ?? path.join(Global.Path.data, "roadmap-audit-attempts")
}

function attemptsPath(root: string): string {
  return path.join(auditAttemptsDir(), `${createHash("sha1").update(root).digest("hex").slice(0, 16)}.json`)
}

function modeOf(value: AuditMode | undefined): AuditMode {
  return value ?? "full"
}

function sameState(attempt: AuditLast, state: AuditState): boolean {
  return (
    attempt.head === state.head &&
    attempt.done === state.done &&
    (state.mode === undefined || modeOf(attempt.mode) === state.mode)
  )
}

/** Every attempt recorded for this project root, oldest first. */
export function readAuditAttempts(root: string): AuditAttempt[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(attemptsPath(root), "utf-8"))
  } catch {
    return []
  }
  const rows = Array.isArray(parsed) ? parsed : Array.isArray((parsed as { attempts?: unknown })?.attempts) ? (parsed as { attempts: unknown[] }).attempts : []
  const out: AuditAttempt[] = []
  for (const row of rows) {
    if (!row || typeof row !== "object") continue
    const item = row as Record<string, unknown>
    if (typeof item.head !== "string" || typeof item.done !== "number" || typeof item.ok !== "boolean") continue
    if (typeof item.at !== "number") continue
    const mode = item.mode === "full" || item.mode === "scoped" || item.mode === "completion" ? item.mode : undefined
    out.push({
      head: item.head,
      done: item.done,
      ok: item.ok,
      at: item.at,
      ...(mode ? { mode } : {}),
      ...(typeof item.command === "string" ? { command: item.command } : {}),
      ...(item.interrupted === true ? { interrupted: true } : {}),
      ...(typeof item.interruptedReason === "string" ? { interruptedReason: item.interruptedReason } : {}),
      ...(typeof item.interruptedStreak === "number" && item.interruptedStreak >= 0
        ? { interruptedStreak: item.interruptedStreak }
        : {}),
      ...(item.partial === true ? { partial: true } : {}),
      ...(typeof item.promoted === "number" ? { promoted: item.promoted } : {}),
      ...(typeof item.returned === "number" ? { returned: item.returned } : {}),
      ...(typeof item.remaining === "number" ? { remaining: item.remaining } : {}),
      ...(typeof item.scopeSize === "number" ? { scopeSize: item.scopeSize } : {}),
      ...(typeof item.durationMs === "number" ? { durationMs: item.durationMs } : {}),
      ...(typeof item.buildId === "string" ? { buildId: item.buildId } : {}),
      ...(item.escalated === true ? { escalated: true } : {}),
    })
  }
  return out
}

function write(root: string, attempts: readonly AuditAttempt[]): void {
  const file = attemptsPath(root)
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    // Atomic replace: a crash must leave the previous ring intact, never a
    // half-written file that reads as "no attempts" and re-arms the spin.
    fs.writeFileSync(tmp, JSON.stringify({ attempts: attempts.slice(-ATTEMPT_RING) }, null, 2), "utf-8")
    fs.renameSync(tmp, file)
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      // best-effort cleanup
    }
    log.warn("failed to persist audit attempt", { root, error })
  }
}

/** Append one attempt and return what was stored newest-last. */
export function recordAuditAttempt(root: string, attempt: AuditAttempt): AuditAttempt[] {
  const attempts = [...readAuditAttempts(root), attempt]
  write(root, attempts)
  return attempts.slice(-ATTEMPT_RING)
}

/**
 * The latest attempt whose state equals `state`, or the latest one when the
 * state names no mode. The guard must compare against the attempt of the SAME
 * mode: a scoped PASS must never hide a completion sweep that kept failing.
 */
export function latestAttempt(attempts: readonly AuditAttempt[], state: AuditState): AuditAttempt | undefined {
  for (let index = attempts.length - 1; index >= 0; index -= 1) {
    const attempt = attempts[index]
    if (sameState(attempt, state)) return attempt
  }
  return undefined
}

/**
 * The verdict the guard should compare against: the session goal's own record
 * or the durable project record — whichever is newer FOR THIS STATE. A fresh
 * session has no goal record, and that is exactly when the persisted one must
 * speak.
 */
export function effectiveLast(input: {
  root: string
  goalLast?: AuditLast | undefined
  head: string
  done: number
  mode?: AuditMode
}): AuditLast | undefined {
  const state: AuditState = { head: input.head, done: input.done, ...(input.mode ? { mode: input.mode } : {}) }
  const persisted = latestAttempt(readAuditAttempts(input.root), state)
  const goalLast = input.goalLast
  if (!persisted) return goalLast
  if (!goalLast) return persisted
  if (!sameState(goalLast, state)) return persisted
  return (goalLast.at ?? 0) > persisted.at ? goalLast : persisted
}

/**
 * Mark the attempt of this state as already escalated (P1 filed once).
 *
 * `seed` covers the transition case: the goal from an earlier build carries the
 * streak but no project record yet. Without seeding, the escalation would be
 * filed on every turn.
 */
export function markAttemptEscalated(root: string, state: AuditState, seed?: AuditLast): void {
  const attempts = readAuditAttempts(root)
  const index = attempts.findLastIndex((attempt) => sameState(attempt, state))
  if (index >= 0) {
    if (attempts[index].escalated === true) return
    attempts[index] = { ...attempts[index], escalated: true }
    write(root, attempts)
    return
  }
  if (!seed || !sameState(seed, state)) return
  write(root, [...attempts, { ...seed, at: seed.at ?? Date.now(), escalated: true }])
}

/**
 * The stuck-audit escalation: three interruptions at one state made no
 * progress, so the harness files a P1 once and tells the human the cure.
 * Best-effort — a dead memory daemon must not stop the run.
 */
export function escalationNeeded(input: { recorded?: AuditAttempt; last: AuditLast }): boolean {
  if (input.last.interrupted !== true) return false
  if ((input.last.interruptedStreak ?? 1) < 3) return false
  return input.recorded?.escalated !== true
}
