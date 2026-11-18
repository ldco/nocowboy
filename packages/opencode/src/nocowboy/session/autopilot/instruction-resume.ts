import { remediationInstruction, blockedInstruction } from "./instruction-remediation"
import { formatMaxTurns, type Goal } from "../goal"
import { batch } from "./pool"
import type { OpenEscalation } from "./escalations"
import { escalationInstruction } from "./escalations"
import { preflightInstruction } from "./instruction-preflight"

import { isolationInstruction } from "./instruction-isolation"
import { batchWidth } from "./width"

/**
 * The resume check every continuation starts with. A process can die (crash,
 * kill, freeze) in the middle of an item, so the next process must continue
 * that item instead of taking the next unstarted roadmap entry. The durable
 * signals of interrupted work are the in-progress status, a prepared task
 * branch/worktree, uncommitted files in it, and the item's task progress.
 */
export function resumeInstruction(parallel = 1): string {
  const width = batchWidth(parallel)
  return [
    "RESUME FIRST — an interrupted run continues; it never restarts from the top of the list:",
    '1. worktree(action="status"): an existing branch/worktree with commits or uncommitted files is work already in flight, not free work. One with neither was claimed but never started — give it a worker now.',
    "2. docs/roadmap.json: any `in_progress` item is where the previous process stopped. Resume THAT item before anything else.",
    "2b. Any `in_review` item is with its reviewer: unfinished work, not a free slot. Resume that reviewer, record the verdict and merge it before taking the next item.",
    "3. In that worktree run `git status --short` and `git log --oneline -5`: uncommitted edits and task-branch commits are progress to continue, not work to discard.",
    "4. The item's NUTAUSIK task (nutausik_task_progress) names the next unfinished step — resume there.",
    width > 1
      ? `The pool has ${width} slots: a claimed item still needs its worker, so start those beside the resumed work and fill the remaining free slots with ready items. Never launch a second worker for an item that already has one.`
      : "Never start a new roadmap item while an in_progress or in_review item, an existing task branch/worktree, or uncommitted item work exists.",
    "If a worker already ran for the item, continue it with task_id (or review its output); do not launch a second worker from scratch.",
    width > 1
      ? "In a parallel run an item is finished when it merges (or is genuinely blocked and aborted); the pool keeps the other slots moving in the meantime."
      : "Once the interrupted item is merged (or genuinely blocked and aborted), THEN take the next item.",
  ].join("\n")
}

/**
 * The exact continuation for a run picked up in a new session or a resumed
 * turn.
 *
 * This is deliberately NOT the conductor template and NOT the "resume first"
 * discovery checklist: those bootstrap a run the harness has no state for.
 * Once the harness knows the roadmap, the in-flight items and the prepared
 * worktrees, making the model re-derive them is pure token waste. State the
 * facts, name the batch, restate the gate — that is the whole message.
 */
export interface ResumeHandoffInput {
  condition: string
  turn: number
  maxTurns: number
  /**
   * Work already in flight: the slot pool's active claims (inherited and
   * this run's), not only the roadmap's `in_progress` rows. An in-flight item
   * keeps its row `planned` until it merges, so the status column alone
   * reports "nothing in progress" for a full pool.
   */
  inProgress: string[]
  /** Items the harness claimed in this step: the only new work that may start. */
  batch: string[]
  /** The subset of `batch` this step claimed (stated apart from resumed work). */
  claimed?: readonly string[]
  parallel?: number
  /** Pre-rendered isolated-worktree protocol (see isolationInstruction). */
  isolation?: string
  /** Pre-rendered repair routing for audit failures (see remediationInstruction). */
  remediation?: string
  /** The session this run moved from, when it was adopted by a new task. */
  transferredFrom?: string
  /** The whole-roadmap audit is pending — no new work may start. */
  auditDue?: boolean
  /** Pre-rendered blocked-work routing (see blockedInstruction). */
  blocked?: string
  /** Harness-resolved health + resume state (see `preflightInstruction`). */
  preflight?: string
  /** Open escalations (ADR-015) — first priority inside the continuation. */
  escalations?: readonly OpenEscalation[]
  project?: string
}

/** What the run may start, stated before the batch: resumed work outranks it. */
function progressLine(input: ResumeHandoffInput, resumed: string[]): string {
  if (resumed.length > 0) return `In progress — resume exactly these first: ${resumed.join(", ")}.`
  if (input.batch.length > 0) return `Nothing is in progress. The batch to start now: ${input.batch.join(", ")}.`
  return "Nothing is in progress and no item is ready — report the exact blocker instead of inventing work."
}

function claimedLine(input: ResumeHandoffInput, resumed: string[]): string[] {
  const claimed = input.claimed
  if (!claimed || claimed.length === 0 || resumed.length === 0) return []
  return [
    `Newly claimed by the harness in this step: ${claimed.join(", ")}. Start these beside the resumed work — they are the only new items this run may start; never start an item the harness did not claim.`,
  ]
}

/** The slot-pool protocol, including the resume barrier that holds it empty. */
function poolLines(input: ResumeHandoffInput, resumed: string[], width: number): string[] {
  if (input.batch.length === 0 && input.inProgress.length === 0) return []
  const barrier =
    resumed.length > 0 && input.batch.length === 0
      ? [
          "RESUME BARRIER: this run claims no new item until every item above has merged, been blocked or been aborted. A merge frees its slot, but the freed slot stays empty while the barrier holds.",
        ]
      : []
  return [
    `Slot pool (width ${width}): one worker and one worktree per item, every worker call in ONE assistant message, merges one at a time.`,
    "A slot frees the moment its item is merged (or blocked/abandoned): the harness immediately claims the next ready item in roadmap order and names it in the next continuation — once the resume barrier is drained. Never wait for the rest of the pool, and never start an item the continuation did not claim.",
    ...barrier,
    "Completion audit still alone promotes merged work to done; it runs when the pool drains (nothing ready) or at a boundary and does not hold items that are still in flight.",
  ]
}

/**
 * The exact continuation for a run picked up in a new session or a resumed
 * turn.
 *
 * This is deliberately NOT the conductor template and NOT the "resume first"
 * discovery checklist: those bootstrap a run the harness has no state for.
 * Once the harness knows the roadmap, the in-flight items and the prepared
 * worktrees, making the model re-derive them is pure token waste. State the
 * facts, name the batch, restate the gate — that is the whole message.
 */
export function resumeHandoff(input: ResumeHandoffInput): string {
  const width = batchWidth(input.parallel)
  const escalationBlock = escalationInstruction(input.escalations ?? [], input.project)
  // Work this run inherited or was already doing, apart from what it claimed
  // this step: a brand-new run has nothing to "resume", only a batch to start.
  const carried = input.inProgress.filter((id) => !(input.claimed ?? []).includes(id))
  // A caller that names in-flight work without naming what it claimed still
  // must not be told "nothing is in progress": everything listed is resumed.
  const resumed = carried.length === 0 && input.batch.length === 0 ? input.inProgress : carried
  return [
    `<roadmap-continue turn="${input.turn}/${formatMaxTurns(input.maxTurns)}">`,
    ...(input.transferredFrom
      ? [`This session continues the roadmap run that was active in session ${input.transferredFrom}; the goal and its turn counter moved here.`]
      : ["This session continues the roadmap run that is already in flight."]),
    `Goal (unchanged — do not re-arm or restart it): "${input.condition}"`,
    ...(escalationBlock ? [escalationBlock] : []),
    progressLine(input, resumed),
    ...claimedLine(input, resumed),
    ...(input.blocked ? [input.blocked] : []),
    ...poolLines(input, resumed, width),
    ...(input.preflight ? [input.preflight] : []),
    ...(input.isolation ? [input.isolation] : []),
    ...(input.remediation ? [input.remediation] : []),
    "Gate (per item, independent of the batch): worker → in_review → that item's reviewer with evidence → review_verdict → APPROVED enqueues and merges (merged) → completion-audit → completed. REJECTED resumes the SAME worker; two review cycles, then blocked with the exact finding. Do not mark an item done yourself; the audit promotes it. Do not start the next batch before the audit passes.",
    ...(input.auditDue
      ? [
          "Merged work awaits completion-audit. It runs automatically at the turn boundary; start no new work until it passes. Call completion_audit(action=\"run\") only if the automatic run could not produce a verdict, and report what it returned.",
        ]
      : []),
    "</roadmap-continue>",
  ].join("\n")
}
