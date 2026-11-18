import { blockedInstruction } from "./instruction-remediation"
import type { ExhaustedTask } from "@/nocowboy/roadmap/worker-session"
import { type PreflightStages } from "../preflight-stages"
import { batch } from "./pool"
import { escalationText } from "./escalations"
import { scopeInstruction } from "./instruction-preflight"
import { resumeInstruction } from "./instruction-resume"
import { stageInstruction } from "./instruction-stage"

/** The instruction appended as a synthetic user message to keep the run going. */
export function continuationText(input: {
  condition: string
  turn: number
  maxTurns: number
  /**
   * Measured repository state at the end of the previous turn. The text uses
   * it to forbid re-running work that already happened: a continuation that
   * only says "the goal is not met" invites the model to repeat the same
   * verification, which is exactly what the 2026-11-10 loop did.
   */
  evidence?: string
  /** Work in flight: pool active claims (see stageInstruction). */
  inProgress?: string[]
  /** Newly claimed this step (the only new work that may start). */
  claimed?: readonly string[]
  escalate?: boolean
  parallel?: number
  isolation?: string
  audit?: string
  remediation?: string
  auditDue?: boolean
  /** Pre-rendered blocked-work routing (see blockedInstruction). */
  blocked?: string
  /** Items with the reviewer: unfinished work the continuation must name. */
  inReview?: readonly string[]
  /** Durable per-item stage, so an approved-but-unmerged item is not re-reviewed. */
  stages?: PreflightStages
  /** Items whose subagent retry budget is spent: the run must not start new work. */
  stuckReviews?: readonly ExhaustedTask[]
  /** A roadmap run: carries the scope wall and the resume-before-new-work check. */
  roadmap?: boolean
  /**
   * Whether to inject the full scope+resume briefing. Only the very first
   * turn of a run needs it: by the next turn the conductor has the protocol
   * in context and the harness has already resolved the exact batch, so
   * repeating the discovery checklist makes it re-read worktree/git state
   * every turn (wasted tokens). Defaults to true for callers that do not opt
   * out.
   */
  full?: boolean
}): string {
  return [
    `<autopilot-continue turn="${input.turn}/${input.maxTurns}">`,
    `The session goal is not met yet: "${input.condition}".`,
    ...(input.evidence ? [input.evidence] : []),
    "Continue working autonomously toward it. Do the next concrete step now.",
    "- Do not ask the user to continue and do not stop to confirm.",
    "- Start with a tool call: no preamble, no plan narration, no self-reflection on what you are about to do.",
    "- Do NOT re-run verification that already passed. If the work above is complete, report completion and stop; if blocked, name the exact blocker and stop.",
    "- Verify progress with real commands (tests, lint, build) only for work this turn actually changes.",
    ...(input.roadmap
      ? input.full === false
        ? [
            "Stay in scope: only docs/roadmap.json items (status planned/in_progress).",
            "The isolated-worktree block below IS the in-flight work the harness resolved: continue it. Do not re-derive state with worktree/git sweeps.",
            "A named worktree may carry partial work — resume that worker (task_id) instead of launching a second one from scratch.",
          ]
        : [scopeInstruction(), resumeInstruction(input.parallel)]
      : []),
    stageInstruction(
      input.inProgress ?? [],
      input.parallel ?? 1,
      input.auditDue === true,
      !!input.blocked,
      input.inReview ?? [],
      input.stuckReviews ?? [],
      input.claimed ?? [],
      input.stages,
    ),
    ...(input.blocked ? [input.blocked] : []),
    ...(input.isolation ? [input.isolation] : []),
    ...(input.audit ? [input.audit] : []),
    ...(input.remediation ? [input.remediation] : []),
    ...(input.escalate ? [escalationText()] : []),
    "- If the goal is genuinely impossible or blocked, say exactly why and stop.",
    "</autopilot-continue>",
  ].join("\n")
}
