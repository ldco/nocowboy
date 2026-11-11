import type { Command } from "@/command"
import AUTOPILOT from "./autopilot.txt"
import COMMIT_CLEAN from "./commit-clean.txt"
import COMPLETION_AUDIT from "./completion-audit.txt"
import PROJECT_AUDIT from "./project-audit.txt"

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
 * /completion-audit — run the completion audit in the trunk and settle every merged item.
 *
 * The harness intercepts it deterministically, exactly like `/commit-clean`;
 * the template is only the fallback if that interception is unreachable. It
 * gives the operator a keyboard path to settle merged items, which otherwise
 * could only be settled from an agent turn. `roadmap-audit` remains a
 * one-release alias (see docs/reference/audit-terminology.md).
 */
export function completionAuditCommand(): Command.Info {
  return {
    name: "completion-audit",
    description: "Run the completion audit — verify the merged trunk and promote or return every merged item",
    when: "When the roadmap shows merged items and you want the completion audit to accept or reject them.",
    agent: "auto",
    template: COMPLETION_AUDIT,
    hints: [],
  }
}

/**
 * /project-audit — run the project audit (agent pass + scan) and write
 * docs/audit/<date>-project-audit.md.
 *
 * The harness intercepts it deterministically, like `/completion-audit`: the
 * command is the user-facing entry point for the same full-scope project audit
 * the TUI action starts, and the template is only the fallback if that
 * interception is unreachable. It never imports the backlog and never touches
 * docs/roadmap.json. `audit` remains a one-release alias (see
 * docs/reference/audit-terminology.md).
 */
export function projectAuditCommand(): Command.Info {
  return {
    name: "project-audit",
    description: "Run the project audit (agents + scan) and write docs/audit/<date>-project-audit.md",
    when: "When you want a Codex-level code audit at the current HEAD: agents read the code against requirements, the deterministic scan runs alongside them, and both land in a durable report.",
    agent: "auto",
    template: PROJECT_AUDIT,
    hints: [],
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
