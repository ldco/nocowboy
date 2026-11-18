// The audit entry point: single-flight lock, trunk lock, then mode dispatch.

import { rmSync } from "node:fs"
import { emptyRun, type AuditInput, type AuditRun } from "./types"
import { reapStaleVerifiers } from "./verifier-reap"
import { acquireAuditLock } from "./lock"
import { summarize } from "./paths"
import { prepareRun } from "./prepare"
import { runCompletionWave } from "./completion"
import { runScoped } from "./scoped"
import { runFull } from "./full-run"
import { FOREIGN_SECTION_WAIT_MS, withTrunkLock } from "@/nocowboy/roadmap/trunk-lock"

/** Run the whole-roadmap verifier in the trunk. Never throws. */
export async function run(input: AuditInput): Promise<AuditRun> {
  // A previous process may have left a verifier group running. Reap it before
  // this audit starts, so ghosts do not accumulate across restarts.
  await reapStaleVerifiers()
  // Only one audit may run per project root: they share `build/`, the database
  // and Playwright, so two concurrent runs produce false FAILs that self-heal
  // turns into re-opened DONE work (2026-11-05). Acquire BEFORE any status
  // mutation, so only the owner normalizes and settles.
  const lock = acquireAuditLock(input.root)
  if (!lock.acquired) {
    const snapshot = summarize(input.root)
    const summary = snapshot.ok ? snapshot.summary : undefined
    return {
      ...emptyRun(),
      busy: true,
      error: lock.pid
        ? `another roadmap audit is already running for this project (pid ${lock.pid})`
        : "another roadmap audit is already running for this project",
      done: summary?.done ?? 0,
      total: summary?.total ?? 0,
      inProgress: summary?.inProgress ?? [],
    }
  }
  try {
    // The trunk writer lock serializes completion-audit with finish/merge across runner
    // processes: an item merged mid-audit would otherwise never be covered by
    // this verdict. Reentrant when the merge-queue drain already holds it.
    // An audit may have to wait for a foreign finish/verify section: the long
    // wait is explicit here, not the default every caller inherits.
    return await withTrunkLock(input.root, () => runLocked(input), {
      timeoutMs: FOREIGN_SECTION_WAIT_MS,
    })
  } finally {
    rmSync(lock.path, { force: true })
  }
}

async function runLocked(input: AuditInput): Promise<AuditRun> {
  const prepared = prepareRun(input)
  if (!prepared.ok) return prepared.result
  const state = prepared.prepared
  // A completion audit promotes, so it runs one feature at a time and writes
  // each promotion before the next one: an interruption must leave durable
  // progress instead of discarding the whole batch (the PM4 2 h 03 min spin).
  if (state.mode === "completion") {
    return runCompletionWave({
      input: state.input,
      rows: state.rows,
      scope: state.scope,
      timeoutMs: state.timeoutMs,
      warnings: state.warnings,
      summary: state.summary,
    })
  }
  if (state.mode === "scoped") {
    return runScoped({
      input: state.input,
      rows: state.rows,
      scope: state.scope,
      timeoutMs: state.timeoutMs,
      warnings: state.warnings,
      summary: state.summary,
    })
  }
  return runFull(state)
}
