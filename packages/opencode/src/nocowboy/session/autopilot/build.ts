import { remediationInstruction, blockedInstruction } from "./instruction-remediation"
import type { ExhaustedTask } from "@/nocowboy/roadmap/worker-session"
import { MessageID, PartID, type SessionID } from "@/session/schema"
import type { MessageV2 } from "@/session/message-v2"
import { type Goal } from "../goal"
import { type PreflightStages } from "../preflight-stages"
import { stallAction } from "./items"
import { scopeInstruction } from "./instruction-preflight"

import { isolationInstruction } from "./instruction-isolation"
import { auditInstruction } from "./instruction-audit"
import { continuationText } from "./continuation-text"

/**
 * Build a synthetic user message from raw text. It copies the agent/model/
 * tools of the previous user message so the next turn resolves the same way,
 * and marks the text part `synthetic` so the UI can tell it apart from a real
 * instruction. Shared by the autopilot continuation and the stop-hook
 * continuation (same re-entry mechanism, different instruction text).
 */
export function buildMessage(input: {
  sessionID: SessionID
  text: string
  previous: Pick<MessageV2.User, "agent" | "model" | "tools">
  now?: number
}): { info: MessageV2.User; part: MessageV2.TextPart } {
  const now = input.now ?? Date.now()
  const info: MessageV2.User = {
    id: MessageID.ascending(),
    sessionID: input.sessionID,
    role: "user",
    time: { created: now },
    agent: input.previous.agent,
    model: input.previous.model,
    tools: input.previous.tools,
  }
  const part: MessageV2.TextPart = {
    id: PartID.ascending(),
    sessionID: input.sessionID,
    messageID: info.id,
    type: "text",
    text: input.text,
    synthetic: true,
    time: { start: now, end: now },
  }
  return { info, part }
}

/**
 * Build the synthetic user message that restarts the loop for a goal.
 */
export function buildContinuation(input: {
  sessionID: SessionID
  goal: Goal
  /** Measured repository state, rendered into the continuation (see continuationText). */
  evidence?: string
  previous: Pick<MessageV2.User, "agent" | "model" | "tools">
  /** Work in flight: the slot pool's active claims (see continuationText). */
  inProgress?: string[]
  /** Newly claimed this step: the only new work that may start. */
  claimed?: readonly string[]
  /** Add the strong stall nudge (see stallAction). */
  escalate?: boolean
  /**
   * Parallel width for a roadmap run. The harness passes the goal width
   * (DEFAULT_ROADMAP_PARALLEL for a new run); omitting it means sequential,
   * which is what a custom judged goal always is.
   */
  parallel?: number
  /** Pre-rendered isolated-worktree protocol (see isolationInstruction). */
  isolation?: string
  /** Pre-rendered whole-roadmap audit instruction (see auditInstruction). */
  audit?: string
  /** Pre-rendered repair routing for audit failures (see remediationInstruction). */
  remediation?: string
  /** Pre-rendered blocked-work routing (see blockedInstruction). */
  blocked?: string
  /** Items with the reviewer: unfinished work the continuation must name. */
  inReview?: readonly string[]
  /** Durable per-item stage, so an approved-but-unmerged item is not re-reviewed. */
  stages?: PreflightStages
  /** Items whose subagent retry budget is spent: the run must not start new work. */
  stuckReviews?: readonly ExhaustedTask[]
  /** Whether the harness is blocking the next stage on the audit. */
  auditDue?: boolean
  /** A roadmap run: scope wall + resume-before-new-work (see scopeInstruction). */
  roadmap?: boolean
  /** Full scope+resume briefing only when needed (first turn / restore / ambiguous). */
  full?: boolean
  now?: number
}): { info: MessageV2.User; part: MessageV2.TextPart } {
  return buildMessage({
    sessionID: input.sessionID,
    previous: input.previous,
    now: input.now,
    text: continuationText({
      condition: input.goal.condition,
      turn: input.goal.react,
      maxTurns: input.goal.maxTurns,
      evidence: input.evidence,
      inProgress: input.inProgress,
      claimed: input.claimed,
      escalate: input.escalate,
      parallel: input.parallel,
      isolation: input.isolation,
      audit: input.audit,
      remediation: input.remediation,
      blocked: input.blocked,
      inReview: input.inReview,
      stages: input.stages,
      stuckReviews: input.stuckReviews,
      auditDue: input.auditDue,
      roadmap: input.roadmap,
      full: input.full,
    }),
  })
}
