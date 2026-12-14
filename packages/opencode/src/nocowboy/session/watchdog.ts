//
// nocowboy_change — subagent hang watchdog: timeout resolution + shared copy.
//
// Effective timeout = env override (RuntimeFlags) ?? config ?? built-in default.
// 0 means disabled.
//
import type { Config } from "@/config/config"
import type { RuntimeFlags } from "@/effect/runtime-flags"
import { resolveTimeout, type TimeoutSources } from "./tool-deadline"

// ADR-013: these are transport-liveness budgets, not patience budget.
// 10 minutes of silence is not a slow process, it is a dead connection or a
// frozen child — and every minute of it is billed.
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 120_000
export const DEFAULT_STREAM_FIRST_EVENT_TIMEOUT_MS = 90_000
export const DEFAULT_SUBAGENT_STALL_TIMEOUT_MS = 180_000
export const DEFAULT_SUBAGENT_MAX_RUNTIME_MS = 0
// Total wall-clock bound for ONE LLM stream. 0 = disabled (historical). Turned
// on via env in nc-run T0: `NOCOWBOY_STREAM_MAX_RUNTIME_MS=600000`.
// A turn that slowly trickles events forever still gets cancelled here,
// even though per-gap idle never trips (see stream-idle.ts withMaxRuntime).
export const DEFAULT_STREAM_MAX_RUNTIME_MS = 0

type Sources = { flags: RuntimeFlags.Info; config: Config.Info }

export function streamIdleTimeoutMs({ flags, config }: Sources) {
  return flags.streamIdleTimeoutMs ?? config.experimental?.stream_idle_timeout_ms ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS
}

/**
 * Time-to-first-event budget. Separate from the between-events idle timeout:
 * a huge prompt can legitimately prefill for minutes before the first token,
 * and killing that aborts healthy requests on any provider. Never allowed
 * below the idle budget (see llm.ts).
 */
export function streamFirstEventTimeoutMs({ flags, config }: Sources) {
  return (
    flags.streamFirstEventTimeoutMs ??
    config.experimental?.stream_first_event_timeout_ms ??
    DEFAULT_STREAM_FIRST_EVENT_TIMEOUT_MS
  )
}

export function subagentStallTimeoutMs({ flags, config }: Sources) {
  return (
    flags.subagentStallTimeoutMs ?? config.experimental?.subagent_stall_timeout_ms ?? DEFAULT_SUBAGENT_STALL_TIMEOUT_MS
  )
}

export function subagentMaxRuntimeMs({ flags, config }: Sources) {
  return flags.subagentMaxRuntimeMs ?? config.experimental?.subagent_max_runtime_ms ?? DEFAULT_SUBAGENT_MAX_RUNTIME_MS
}

/** Total wall-clock bound for ONE LLM stream (whole turn, not just gaps). */
export function streamMaxRuntimeMs({ flags }: Sources) {
  return flags.streamMaxRuntimeMs ?? DEFAULT_STREAM_MAX_RUNTIME_MS
}

/**
 * Interval for the in-flight tool heartbeat (0 = disabled).
 *
 * A running tool emits no stream events, so without a heartbeat a tool that
 * runs longer than the stall threshold would be mistaken for a stalled
 * subagent. The heartbeat keeps the session "active" while a tool is in
 * flight, bounded by the stall window itself (see Activity.keepAlive) so a
 * genuinely runaway tool still trips the watchdog shortly after.
 *
 * Must stay above Activity's 1s touch throttle to be observable.
 */
export function toolHeartbeatIntervalMs(stallMs: number) {
  if (stallMs <= 0) return 0
  return Math.max(1_000, Math.min(60_000, Math.floor(stallMs / 3)))
}

/**
 * How long the in-flight tool heartbeat may keep a session "active" (ADR-027).
 *
 * A tool that is actively executing IS progress. Its own deadline
 * (`ToolDeadline.resolveTimeout`) is the runaway bound — a hung tool is aborted
 * by `ToolDeadlineError`, not by the subagent stall watchdog. Bounding the
 * heartbeat at the stall window instead cancelled every tool that ran longer
 * than it (the merge queue running a feature's verify inside `review_verdict`
 * was cancelled at ~2x the stall window; PM4 2026-11-14).
 *
 * Interactive tools have no deadline (`resolveTimeout` returns 0); they keep the
 * stall window as before, because their wait belongs to the human.
 */
export function toolHeartbeatMaxMs(input: { tool: string; stallMs: number; sources?: TimeoutSources }): number {
  const deadline = resolveTimeout(input.tool, input.sources ?? {})
  return deadline > 0 ? deadline : input.stallMs
}

/** Tool error shown to the parent agent when a subagent is cancelled for stalling. */
export function stalledFailureText(input: {
  description: string
  subagent: string
  sessionID: string
  idleMs: number
  thresholdMs: number
}) {
  return [
    `Subagent "${input.description}" (${input.subagent}) stopped responding for ${Math.round(input.idleMs)}ms and was cancelled to avoid hanging forever.`,
    `task_id: ${input.sessionID}`,
    `reason: no progress (no stream events, no tool completion) for ${Math.round(input.idleMs)}ms (threshold ${input.thresholdMs}ms).`,
    "recovery:",
    "- Resume the SAME subagent: call task with this task_id and the item directory (directory=\".nocowboy/worktrees/<item>\"). A leased run refuses a writing agent without a directory; the harness restores it from the item record when it is omitted.",
    "- Do NOT start a fresh worker for the same item: that discards its context and re-runs the heavy gates.",
    "- Take over the work directly in this thread if the subagent cannot make progress.",
    "- If the subagent is legitimately slow (long build/test), raise experimental.subagent_stall_timeout_ms (0 disables the watchdog).",
  ].join("\n")
}

/** Tool error shown to the parent agent when a subagent is cancelled for exceeding the wall-clock cap. */
export function maxRuntimeFailureText(input: {
  description: string
  subagent: string
  sessionID: string
  maxRuntimeMs: number
}) {
  return [
    `Subagent "${input.description}" (${input.subagent}) exceeded the maximum runtime of ${input.maxRuntimeMs}ms and was cancelled.`,
    `task_id: ${input.sessionID}`,
    "recovery:",
    "- Resume the SAME subagent with this task_id; do not start a fresh worker for the same item.",
    "- If this task legitimately needs longer, raise experimental.subagent_max_runtime_ms (0 disables the cap).",
  ].join("\n")
}

/**
 * Terminal result after the per-item attempt budget is spent. This is a normal
 * tool result, not a thrown error: the conductor must report the blocker, not
 * read it as "try once more" (the 2026-11-06 seven-dispatch loop).
 */
export function attemptBudgetText(input: {
  description: string
  taskID: string
  attempts: number
  max: number
}) {
  return [
    `ATTEMPT BUDGET EXHAUSTED for "${input.description}" (${input.attempts}/${input.max} interrupted runs).`,
    `task_id: ${input.taskID}`,
    "No new worker was started.",
    "Do NOT dispatch another worker for this item.",
    "Report the blocker with the evidence from the last run, or take over in the main thread.",
    "A deliberate override is possible only by resuming this exact task_id.",
  ].join("\n")
}

/**
 * First stall alarm: the subagent is slow, not necessarily dead.
 *
 * ADR-013 escalates instead of killing: at the stall threshold the parent is
 * told, the child keeps its context and continues; only at twice the threshold
 * is it cancelled. Killing at the first sign loses work the user already paid for.
 */
export function stalledNoticeText(input: { description: string; idleMs: number; thresholdMs: number }) {
  return [
    `Subagent "${input.description}" has produced no progress for ${Math.round(input.idleMs)}ms (threshold ${input.thresholdMs}ms).`,
    `It keeps running and keeps its context; it will be cancelled only after ${Math.round(input.thresholdMs * 2)}ms of silence.`,
    "If it is legitimately slow (a long build or test), raise experimental.subagent_stall_timeout_ms.",
  ].join(" ")
}

/** Report shown by task_status while a subagent is still running but idle past the stall threshold. */
export function stalledStatusText(input: { idleMs: number; thresholdMs: number }) {
  return [
    `The subagent appears frozen: no progress for ${Math.round(input.idleMs)}ms (stall threshold ${input.thresholdMs}ms).`,
    "Stop waiting. Resume the same task_id, or take over the work directly. Never start a fresh worker for the same item.",
    "If it is legitimately slow, raise experimental.subagent_stall_timeout_ms.",
  ].join(" ")
}
