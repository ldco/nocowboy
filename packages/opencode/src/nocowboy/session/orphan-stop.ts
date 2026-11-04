import * as Log from "@nocowboy/core/util/log"
import { LiveRuns } from "@/session/live-runs"
import { BackgroundProcess } from "@/nocowboy/background-process"
import { ClientPresence } from "@/server/client-presence"
import { GoalService } from "./goal"

const log = Log.create({ service: "session.orphan-stop" })

let watching = false
let running: Promise<Result> | undefined

/**
 * Test processes share one module graph across files: a server test that opens
 * and closes an event stream would otherwise sweep the runs of the next test.
 * Opt in with NOCOWBOY_ORPHAN_STOP=1 when the sweep itself is under test.
 */
function enabled(): boolean {
  if (process.env.NOCOWBOY_ORPHAN_STOP === "0") return false
  if (process.env.NODE_ENV === "test") return process.env.NOCOWBOY_ORPHAN_STOP === "1"
  return true
}

export type Result = {
  /** Sessions whose autopilot flag was turned off. */
  paused: string[]
  /** Sessions whose in-flight runner was interrupted. */
  aborted: string[]
}

const empty = (): Result => ({ paused: [], aborted: [] })

/**
 * Stop work when the project that owns it has no window left.
 *
 * The daemon is shared on purpose, but project work is not shared: a roadmap
 * or a long prompt belongs to the project window(s) that can watch it. When the
 * last window of that project dies, its request is gone while its fiber keeps
 * calling tools and spending tokens. Pausing the project's `auto` goals makes
 * sure no continuation is injected, and cancelling its live runners interrupts
 * the turn that is already running (subagents included — they register their
 * own runners under the same project directory).
 *
 * Two scopes:
 *  - `projectGone(dir)` — the last window of one project died; stop only that
 *    project's work, other projects keep running. This is the normal path.
 *  - `stop()` — every UI is gone; nothing can be supervised, so every armed
 *    goal and every in-flight run stops (including unowned CLI work that
 *    happened to be running while a UI was open).
 */
export namespace OrphanStop {
  /**
   * Turn autopilot off for armed goals. With `project` only that project's
   * goals are touched; without it every armed goal is (all clients are gone).
   */
  export function pauseAutoGoals(project?: string): string[] {
    const paused: string[] = []
    for (const { sessionID, goal } of GoalService.list()) {
      if (!goal.auto) continue
      if (project !== undefined && goal.project !== project) continue
      GoalService.setAuto(sessionID, false)
      paused.push(sessionID)
    }
    return paused
  }

  /**
   * The last window of `project` is gone: stop that project's work. Scoped per
   * project, so two projects closing at once must not share a single-flight
   * guard — that would drop the second sweep.
   */
  export async function projectGone(project: string): Promise<Result> {
    if (!enabled()) return empty()
    const paused = pauseAutoGoals(project)
    const aborted = await LiveRuns.cancelAll(project)
    // Background processes are project work too. Left alive, one dev server
    // keeps the shared daemon (and its idle watchdog) up with no window.
    const processes = await BackgroundProcess.stopProject(project).catch((err) => {
      log.warn("failed to stop project background processes", { project, err })
      return 0
    })
    if (paused.length > 0 || aborted.length > 0 || processes > 0) {
      log.info("stopped work of a closed project window", { project, paused, aborted, processes })
    }
    return { paused, aborted }
  }

  /**
   * No UI is left. Single-flight: a second call while a sweep is running joins
   * it, so overlapping timers cannot cancel the same run twice.
   */
  export function stop(): Promise<Result> {
    if (!enabled()) return Promise.resolve(empty())
    return run(async () => {
      const paused = pauseAutoGoals()
      const aborted = await LiveRuns.cancelAll()
      if (paused.length > 0 || aborted.length > 0) {
        log.info("stopped unattended work: no client is attached", { paused, aborted })
      }
      return { paused, aborted }
    })
  }

  function run(work: () => Promise<Result>): Promise<Result> {
    if (running) return running
    running = work().finally(() => {
      running = undefined
    })
    return running
  }

  /**
   * Wire the sweeps to client presence. Registered once per process; the
   * daemon is the only server that outlives its clients, and an embedded
   * server dies with the TUI that hosts it.
   */
  export function watch(): void {
    if (watching) return
    watching = true
    ClientPresence.onIdle((event) => {
      // Always sweep the project that just closed (this also stops its
      // background processes). When it was the last client, additionally stop
      // every unattended run, including CLI work that had no window.
      const sweeps: Promise<Result>[] = []
      if (event.project) sweeps.push(projectGone(event.project))
      if (event.allClientsGone) sweeps.push(stop())
      if (sweeps.length === 0) return
      void Promise.all(sweeps).catch((err) => log.warn("orphan stop failed", { err }))
    })
  }

  /** Test hook: drop the registration and in-memory state. */
  export function reset(): void {
    watching = false
    running = undefined
    ClientPresence.reset()
  }
}
