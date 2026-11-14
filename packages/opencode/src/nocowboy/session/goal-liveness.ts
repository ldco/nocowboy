/**
 * Liveness guards for an autonomous goal.
 *
 * The measured failure this module exists for (2026-11-10): a custom goal was
 * armed on a task that had already been completed. Autopilot re-injected the
 * goal condition every turn, the judge saw "ran the tests again" as progress,
 * and the session spun for tens of turns re-running the same verification.
 *
 * Two properties were missing and both live here:
 *
 *  - **Progress is measured from the repository, not from the transcript.**
 *    A turn that changed nothing is not work, whatever the model says about it.
 *  - **Wall clock is a budget.** A judged goal has a finite number of turns, but
 *    a turn can be long; an hour of spinning is a failure even inside the turn
 *    budget.
 *
 * Everything here is pure (or takes its git runner as an argument) so the
 * contract is unit-tested without spawning.
 */
import { createHash } from "node:crypto"

/** Consecutive continuations with the same repository state before we stop. */
export const PROGRESS_STALL_LIMIT = 3
/** Consecutive near-identical assistant finals before we stop. */
export const REPEATED_FINAL_LIMIT = 3
/** Wall-clock ceiling for a judged (non-roadmap) autonomous goal. */
export const CUSTOM_GOAL_WALL_MS = 45 * 60_000

export type ProgressSnapshot = {
  /** Stable hash of HEAD + working-tree status. */
  fingerprint: string
  /** `git rev-parse --short HEAD`, or "" when unavailable. */
  head: string
  /** Number of changed paths (working tree + index). */
  changed: number
}

/** Short, stable digest of the two facts that prove a turn changed the repo. */
export function fingerprint(head: string, status: string): string {
  return createHash("sha256").update(`${head}\n${status}`).digest("hex").slice(0, 16)
}

/**
 * Reduces `git status --porcelain` output (or any status text) into a snapshot.
 *
 * Parsing is split from the process call so the guard is testable: the caller
 * supplies the already-read head and status.
 */
export function snapshot(head: string, status: string): ProgressSnapshot {
  const changed = status.split("\n").filter((line) => line.trim().length > 0).length
  return { fingerprint: fingerprint(head, status), head, changed }
}

/**
 * Counts consecutive turns with an unchanged fingerprint.
 *
 * A first observation never stalls: one turn on the same state is the normal
 * shape of "the model is still working". `stalled` flips at `limit`.
 */
export function sameProgress(
  previous: { fingerprint: string; count: number } | undefined,
  current: string,
  limit = PROGRESS_STALL_LIMIT,
): { fingerprint: string; count: number; stalled: boolean } {
  if (!previous || previous.fingerprint !== current) return { fingerprint: current, count: 1, stalled: false }
  const count = previous.count + 1
  return { fingerprint: current, count, stalled: count >= limit }
}

/** Normalizes an assistant final for comparison: whitespace and case only. */
export function normalizeFinal(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase()
}

/**
 * True when the last `limit` assistant finals are the same text.
 *
 * This is the direct catch for verification spam: the model keeps reporting the
 * same state in slightly different whitespace. A final that changes (new
 * evidence, new blocker) resets the run.
 */
export function repeatedFinals(texts: readonly string[], limit = REPEATED_FINAL_LIMIT): boolean {
  if (texts.length < limit) return false
  const tail = texts.slice(-limit).map(normalizeFinal)
  if (tail.some((text) => text.length === 0)) return false
  return tail.every((text) => text === tail[0])
}

/**
 * Wall-clock ceiling for a judged goal.
 *
 * Roadmap runs are long by design (hours across stages) and are bounded by the
 * roadmap itself, so the ceiling applies only to `auto` goals without a
 * roadmap. A goal without `auto` runs only on user turns and cannot spin.
 */
export function wallClockExhausted(input: {
  createdAt: number
  now: number
  auto: boolean
  roadmap: boolean
  limit?: number
}): boolean {
  if (!input.auto || input.roadmap) return false
  return input.now - input.createdAt >= (input.limit ?? CUSTOM_GOAL_WALL_MS)
}

export type GitRunner = (args: readonly string[], cwd: string) => string | undefined

const gitRunner: GitRunner = (args, cwd) => {
  const result = Bun.spawnSync(["git", ...args], { killSignal: "SIGKILL", timeout: 60_000, cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) return undefined
  return new TextDecoder().decode(result.stdout)
}

/** Reads HEAD + working-tree status of `root`; never throws. */
export function collectProgress(root: string, run: GitRunner = gitRunner): ProgressSnapshot | undefined {
  const head = run(["rev-parse", "--short", "HEAD"], root)?.trim()
  const status = run(["status", "--porcelain"], root)
  if (head === undefined || status === undefined) return undefined
  return snapshot(head, status)
}

/** The evidence block the continuation and the judge both receive. */
export function evidenceText(progress: ProgressSnapshot | undefined): string {
  if (!progress) return "Repository evidence unavailable (git could not be read)."
  return `Repository evidence at the end of the previous turn: HEAD ${progress.head || "unknown"}, ${progress.changed} changed path(s).`
}
