/**
 * `/autopilot [scope] [--max-turns N] [--scope minimal]` — the unattended *mode*.
 *
 * With no argument it arms autopilot on the goal that is already active and
 * leaves the target, budget and turn count untouched, so re-arming is
 * idempotent and never restarts a run. A scope argument is the one exception:
 * it starts a new custom goal under autopilot (the judged, bounded form).
 * "Finish the roadmap" is its own target, `/roadmap`.
 *
 * Sub-commands: `status`, `on`/`arm`, `off`/`pause`, `toggle`, `clear`,
 * `resume`, or `<scope> [--max-turns N]`.
 *
 * Lives outside `nocowboy/session/prompt.ts` so the prompt module stays within
 * the structure ratchet; `NoCowboySessionPrompt.handleAutopilotCommand`
 * delegates here.
 */

import type { SessionID } from "@/session/schema"
import { DEFAULT_MAX_TURNS, GoalService, formatMaxTurns } from "@/nocowboy/session/goal"
import { parseMaxTurns } from "@/nocowboy/session/command-args"
import { extractScopeFlag } from "@/nocowboy/session/minimal-scope"

export type AutopilotCommandResult =
  | { kind: "handled"; output: string }
  | { kind: "run"; arguments?: string; minimal?: boolean }

const NO_GOAL = {
  kind: "handled" as const,
  output: "No goal to autopilot. Start one with /goal <condition>, or /roadmap to finish the roadmap.",
}

function run(args: string | undefined, minimal: boolean): AutopilotCommandResult {
  return minimal ? { kind: "run", arguments: args, minimal: true } : { kind: "run", arguments: args }
}

/** `status`, `clear`/`cancel`/`stop` and `off`/`pause`; undefined for anything else. */
function controlSubcommand(sessionID: SessionID, arg: string): AutopilotCommandResult | undefined {
  if (arg === "status") {
    const goal = GoalService.get(sessionID)
    if (!goal) {
      return {
        kind: "handled",
        output: "No autopilot run. Start a goal with /goal <condition>, or /roadmap to finish the roadmap.",
      }
    }
    const status = GoalService.exhausted(sessionID) ? "stopped (budget exhausted)" : "active"
    const mode = goal.auto ? "autopilot" : "manual (arm with /autopilot)"
    return {
      kind: "handled",
      output: `Autopilot: "${goal.condition}" — ${status} — ${mode} — turns: ${goal.react}/${formatMaxTurns(goal.maxTurns)}`,
    }
  }
  if (arg === "clear" || arg === "cancel" || arg === "stop") {
    GoalService.clear(sessionID)
    return { kind: "handled", output: "Autopilot stopped. Returning to normal interactive mode." }
  }
  if (arg === "off" || arg === "pause") {
    const goal = GoalService.setAuto(sessionID, false)
    if (!goal) return { kind: "handled", output: "No active run to pause." }
    return {
      kind: "handled",
      output: `Autopilot paused — goal kept: "${goal.condition}". Re-arm with /autopilot.`,
    }
  }
  return undefined
}

/** `toggle`, `on`/`arm` and `resume`; undefined for anything else. */
function armSubcommand(sessionID: SessionID, arg: string, minimal: boolean): AutopilotCommandResult | undefined {
  if (arg === "toggle") {
    const goal = GoalService.get(sessionID)
    if (!goal) return NO_GOAL
    if (goal.auto) {
      GoalService.setAuto(sessionID, false)
      return {
        kind: "handled",
        output: `Autopilot paused — goal kept: "${goal.condition}". Re-arm with /autopilot.`,
      }
    }
    GoalService.setAuto(sessionID, true)
    // The run is live in this process now: re-stamp a goal restored from a
    // previous server so the live-run rule sees it (see GoalService.touch).
    GoalService.touch(sessionID)
    return run(goal.condition, minimal)
  }
  if (arg === "on" || arg === "arm") {
    const goal = GoalService.get(sessionID)
    if (!goal) return NO_GOAL
    GoalService.setAuto(sessionID, true)
    GoalService.touch(sessionID)
    return run(goal.condition, minimal)
  }
  if (arg === "resume") {
    // Resume an interrupted run WITHOUT resetting the goal or its budget.
    // Used after a restart (headless `run --continue`, or /autopilot resume).
    const goal = GoalService.get(sessionID)
    if (!goal?.auto) {
      return { kind: "handled", output: "No active autopilot run to resume." }
    }
    // Budget and progress untouched; only liveness/ownership re-stamped.
    GoalService.touch(sessionID)
    return run(goal.condition, minimal)
  }
  return undefined
}

export function handleAutopilotCommand(input: {
  sessionID: SessionID
  arguments: string
}): AutopilotCommandResult {
  const argv = input.arguments.split(/\s+/).filter(Boolean)
  const { minimal, words: rawArgv } = extractScopeFlag(argv)
  const arg = rawArgv.join(" ").trim()

  const subcommand =
    controlSubcommand(input.sessionID, arg) ?? armSubcommand(input.sessionID, arg, minimal)
  if (subcommand) return subcommand

  const { maxTurns, words } = parseMaxTurns(rawArgv)
  const scope = words.join(" ").trim()
  if (!scope) {
    // No scope is NOT "the whole roadmap" any more: autopilot is a mode, so it
    // arms the goal already active (target and budget untouched). A roadmap
    // target is started explicitly with /roadmap.
    const goal = GoalService.get(input.sessionID)
    if (!goal) return NO_GOAL
    GoalService.setAuto(input.sessionID, true)
    GoalService.touch(input.sessionID)
    // The template's `$ARGUMENTS` is the target, so the conductor is told the
    // real condition instead of the empty argument list.
    return run(goal.condition, minimal)
  }
  // A custom scope has no deterministic roadmap signal, so the LLM judge
  // decides and the default turn budget bounds the run.
  GoalService.set(input.sessionID, `Autopilot run complete: ${scope}.`, maxTurns ?? DEFAULT_MAX_TURNS, true, false)
  return run(scope, minimal)
}
