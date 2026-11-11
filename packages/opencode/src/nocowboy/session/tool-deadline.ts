//
// nocowboy_change — hard wall-clock deadline for one tool execution.
//
// Incident 2026-11-04: `worktree(finish)` stayed `running` for 67 minutes. The
// provider idle watchdog cannot cover that case — a tool call suspends the LLM
// stream, and ToolBusy deliberately suppressed the watchdog while a tool was in
// flight. Nothing in the tool layer had a per-call deadline, so the turn had no
// upper bound while its process was killed by hand.
//
// The execution site in `session/prompt.ts` wraps every effectful tool in this
// deadline. On expiry it aborts the tool's AbortSignal (which kills the child
// process tree in worktree/shell), interrupts the Effect, releases the busy
// lease, persists a typed `timed_out` part, and fails the call so the model
// sees exactly what happened.
//
// Interactive tools that legitimately wait for a human (`question`, `suggest`)
// are exempt by default: their wait is not an effect the harness can bound.
// Their wait is still bounded by the busy lease + watchdog (ToolBusy).
//
import { Duration, Effect } from "effect"
import type { Tool } from "@/tool/tool"

export class ToolDeadlineError extends Error {
  readonly tool: string
  readonly timeoutMs: number
  readonly startedAt: number
  constructor(input: { tool: string; timeoutMs: number; startedAt: number }) {
    super(
      `The ${input.tool} tool exceeded its ${formatDuration(input.timeoutMs)} deadline and was stopped. ` +
        `Its child processes were killed and the call was aborted. ` +
        `The result was NOT applied. Raise experimental.tool_timeout_by_tool["${input.tool}"] only if the work genuinely needs longer.`,
    )
    this.name = "ToolDeadlineError"
    this.tool = input.tool
    this.timeoutMs = input.timeoutMs
    this.startedAt = input.startedAt
  }
}

export function isToolDeadlineError(error: unknown): error is ToolDeadlineError {
  return error instanceof ToolDeadlineError
}

/** Never let a configured timeout become unbounded (or a negative sleep). */
export const MAX_TIMEOUT_MS = 6 * 60 * 60 * 1000
export const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000

/** Per-tool defaults: generous, but never infinite. */
const TOOL_DEFAULTS: Record<string, number> = {
  worktree: 30 * 60 * 1000,
  completion_audit: 65 * 60 * 1000,
  task: 60 * 60 * 1000,
  task_status: 2 * 60 * 1000,
  bash: 20 * 60 * 1000,
  shell: 20 * 60 * 1000,
}

/**
 * Tools whose effect is a human decision, not a running computation. Their wait
 * is bounded by the user, and killing them would discard an answer in flight.
 * A config override can still impose a deadline if a deployment wants one.
 */
export const INTERACTIVE_TOOLS = new Set(["question", "suggest"])

export type TimeoutSources = {
  experimental?: {
    tool_timeout_ms?: number
    tool_timeout_by_tool?: Record<string, number>
  }
}

function minTimeout(): number | undefined {
  const raw = Number(process.env["NOCOWBOY_TOOL_TIMEOUT_MS"])
  if (!Number.isFinite(raw) || raw <= 0) return undefined
  return raw
}

function bound(value: number): number {
  return Math.min(MAX_TIMEOUT_MS, Math.max(1_000, Math.floor(value)))
}

/**
 * Resolve the deadline for one tool: env override, then per-tool config, then
 * global config, then the per-tool default. Returns 0 only for interactive
 * tools with no explicit override (no deadline by design).
 */
export function resolveTimeout(tool: string, sources: TimeoutSources = {}): number {
  const configured = sources.experimental?.tool_timeout_by_tool?.[tool]
  if (typeof configured === "number" && configured > 0) return bound(configured)
  // 0 disables the deadline only for a tool whose wait belongs to the human.
  // For an effectful tool it means "use the default", never "run unbounded".
  if (configured === 0 && INTERACTIVE_TOOLS.has(tool)) return 0

  const env = minTimeout()
  if (env) return bound(env)

  const global = sources.experimental?.tool_timeout_ms
  if (typeof global === "number" && global > 0) return bound(global)

  if (INTERACTIVE_TOOLS.has(tool)) return 0
  return bound(TOOL_DEFAULTS[tool] ?? DEFAULT_TIMEOUT_MS)
}

export function formatDuration(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`
  return `${(ms / 3_600_000).toFixed(1)}h`
}

export interface DeadlineInput<A, E, R> {
  tool: string
  timeoutMs: number
  /**
   * Called exactly once when the deadline expires, before the effect is
   * interrupted. The caller aborts the tool's AbortController here so child
   * processes are killed.
   */
  onExpire?: (error: ToolDeadlineError) => void
  effect: Effect.Effect<A, E, R>
}

/**
 * Run `effect` under a hard deadline. `0` means no deadline (interactive tools
 * only — {@link resolveTimeout} never returns 0 for an effectful tool).
 */
export function run<A, E, R>(input: DeadlineInput<A, E, R>): Effect.Effect<A, E | ToolDeadlineError, R> {
  if (input.timeoutMs <= 0) return input.effect
  const timeoutMs = bound(input.timeoutMs)
  const startedAt = Date.now()
  return input.effect.pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () => {
        const error = new ToolDeadlineError({ tool: input.tool, timeoutMs, startedAt })
        return Effect.sync(() => input.onExpire?.(error)).pipe(Effect.andThen(Effect.fail(error)))
      },
    }),
  )
}

/** One structured line recorded for every tool lifecycle event. */
export function lifecycle(input: {
  phase: "start" | "end" | "timeout"
  tool: string
  sessionID: string
  callID?: string
  startedAt: number
  durationMs?: number
  timeoutMs?: number
  ok?: boolean
  childPid?: number
  exitCode?: number
  error?: string
}) {
  return {
    ...input,
    ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
  }
}

export const ToolDeadline = { run, resolveTimeout, formatDuration, isToolDeadlineError, ToolDeadlineError, lifecycle }
