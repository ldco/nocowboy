import type { Command } from "@/command"
import AUTOPILOT from "./autopilot.txt"
import COMMIT_CLEAN from "./commit-clean.txt"

/**
 * /autopilot [scope] — the unattended *mode*.
 *
 * The command carries the conductor protocol. The goal itself is set
 * deterministically by `handleAutopilotCommand` in the command handler; this
 * template only tells the agent how to work each turn (worker -> reviewer ->
 * next item) and that the harness will resume it. With no scope it arms the
 * goal that is already active; a scope starts a new custom goal.
 */
export function autopilotCommand(): Command.Info {
  return {
    name: "autopilot",
    description:
      "Autopilot — keep the current goal running unattended (worker → reviewer → next), no human 'continue'",
    when: "When a goal is already set and you want the harness to keep working it unattended.",
    agent: "auto",
    template: AUTOPILOT,
    hints: ["$ARGUMENTS"],
  }
}

/**
 * /roadmap [--max-turns N] — the *target* "finish the roadmap".
 *
 * Shares the conductor protocol with `/autopilot`; the difference is the goal
 * it records: `handleRoadmapCommand` sets an unbounded roadmap goal whose
 * completion is decided from docs/roadmap.json. This is the one-click
 * "finish everything" action, separated from the autopilot mode toggle.
 */
export function roadmapCommand(): Command.Info {
  return {
    name: "roadmap",
    description:
      "Finish the roadmap — unattended run to completion (worker → reviewer → next), no human 'continue'. Items run in isolated worktrees in parallel batches (default 4); --parallel N, --no-isolate",
    when: "When you want to finish docs/roadmap.json end to end without stepping each item by hand.",
    agent: "auto",
    template: AUTOPILOT,
    hints: ["$ARGUMENTS"],
  }
}

/**
 * /commit-clean — stage the whole tree, generate a message, commit, report the
 * SHA. The harness performs it deterministically (SessionPrompt.command
 * intercepts it); the template is the fallback if that interception is ever
 * unreachable.
 */
export function commitCleanCommand(): Command.Info {
  return {
    name: "commit-clean",
    description: "Commit everything — stage all, generate a conventional message, commit, report the short SHA",
    when: "When the whole working tree should go into one conventional commit and you want the SHA reported.",
    agent: "auto",
    template: COMMIT_CLEAN,
    hints: [],
  }
}
