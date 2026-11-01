/**
 * Pure decisions for the run controls in the prompt toolbar.
 *
 * The stop button must answer three questions without any TUI runtime:
 *  - is a run in flight right now (so the control is worth showing)?
 *  - which goal command clears the run after the abort?
 *  - in what order a launcher's cancel reaches the server?
 *
 * Kept free of Solid/OpenTUI imports so it can be unit-tested alone. "In flight" means either autopilot is armed (`auto`) or
 * the server reports a busy/retrying turn; a paused goal on an idle session is
 * NOT a run the stop button should claim to be stopping.
 */

export type RunGoal = { auto: boolean; roadmap?: boolean } | undefined

export type RunStatus = { type: string } | undefined

export function isRunActive(goal: RunGoal, status: RunStatus): boolean {
  if (goal?.auto === true) return true
  return status?.type === "busy" || status?.type === "retry"
}

/**
 * The command that clears the goal behind the run.
 *
 * Only an ARMED goal is cleared. A paused goal (`auto: false`) must survive a
 * stop: stopping a normal busy turn is an abort, not a data-loss event, and the
 * autopilot badge's click-to-pause already promised "the goal is kept". Sending
 * `/roadmap stop` there would silently discard the user's goal.
 *
 * `undefined` means there is nothing to clear (paused or absent goal): aborting
 * the turn is the whole stop.
 */
export function stopCommand(goal: RunGoal): "roadmap" | "autopilot" | undefined {
  if (goal?.auto !== true) return undefined
  return goal.roadmap === true ? "roadmap" : "autopilot"
}

/**
 * Re-arm a paused goal.
 *
 * The argument must be EMPTY: `/roadmap` with no argument re-arms an existing
 * roadmap goal without restarting it, and `/autopilot` with no argument does
 * the same for a custom goal. `/roadmap resume` only runs one turn (it never
 * sets `auto`), and `/autopilot resume` refuses a paused goal — sending either
 * would make the resume button a no-op that still reports success.
 */
export function resumeCommand(
  goal: RunGoal,
): { command: "roadmap" | "autopilot"; arguments: string } | undefined {
  if (!goal || goal.auto) return undefined
  return { command: goal.roadmap === true ? "roadmap" : "autopilot", arguments: "" }
}

/**
 * Cancel a launcher press that is still in flight.
 *
 * Abort is sent first, before waiting for the start request: `session.command`
 * resolves only when the turn finishes, so awaiting it before aborting would
 * make "Stop" feel dead for the whole turn. The start request is awaited before
 * clearing the goal, though — otherwise `/roadmap stop` could race the goal the
 * request is still creating. `resolveSession` is read after the wait because a
 * home launcher learns its session id only once the session exists.
 */
export async function cancelRun(input: {
  /** Session id known right now, if the launcher already had one. */
  sessionID: string | undefined
  /** The launcher request that may still create the session/start the goal. */
  inflight: Promise<unknown> | undefined
  /** Later lookup for the id the request created. */
  resolveSession: () => string | undefined
  abort: (sessionID: string) => Promise<unknown>
  /** Goal-clearing command for an armed run; omitted when there is no goal. */
  clear?: (sessionID: string) => Promise<unknown>
}): Promise<string | undefined> {
  let aborted = false
  if (input.sessionID) {
    await input.abort(input.sessionID).catch(() => undefined)
    aborted = true
  }

  await input.inflight?.catch(() => undefined)

  const id = input.sessionID ?? input.resolveSession()
  if (!id) return undefined
  if (!aborted) await input.abort(id).catch(() => undefined)
  if (input.clear) await input.clear(id).catch(() => undefined)
  return id
}
