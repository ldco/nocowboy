/**
 * The git process seam every worktree stage runs through.
 *
 * `git` wraps `worktree-runner` (streamed, timed, cancellable) and normalizes
 * the result. `Ctx` is the per-run object it carries: timeouts, signal, log,
 * metrics and the governor, so a stage never re-reads configuration.
 */

import { governorLimits } from "@/nocowboy/governor/runtime"
import type { GovernorLimits } from "@/nocowboy/governor/limits"
import type { HeavyGovernor } from "@/nocowboy/governor/heavy"
import type { MetricsSink } from "./metrics"
import {
  createWorktreeLog,
  resolveTimeouts,
  runCommand,
  type CommandKind,
  type WorktreeLog,
  type WorktreeProgress,
  type WorktreeRunOptions,
  type WorktreeTimeouts,
} from "./worktree-runner"

export interface GitResult {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
  kind: CommandKind
  timedOut: boolean
  cancelled: boolean
  elapsedMs: number
  error?: string
}

export interface Ctx {
  root: string
  /** Roadmap item id; keys e2e leases and wait metrics. */
  item: string
  timeouts: WorktreeTimeouts
  signal?: AbortSignal
  onProgress?: (event: WorktreeProgress) => void
  log: WorktreeLog
  metrics?: MetricsSink
  governor?: HeavyGovernor
  governorLimits: GovernorLimits
}

/** Read-only probes must not create a log file on every call. */
export const NOOP_LOG: WorktreeLog = { path: "", write() {} }

export function makeContext(root: string, options: WorktreeRunOptions, id: string, log?: WorktreeLog): Ctx {
  return {
    root,
    item: id,
    timeouts: resolveTimeouts(options),
    signal: options.signal,
    onProgress: options.onProgress,
    log: log ?? createWorktreeLog(root, id),
    ...(options.metrics ? { metrics: options.metrics } : {}),
    ...(options.governor ? { governor: options.governor } : {}),
    governorLimits: options.governorLimits ?? governorLimits(),
  }
}

export function emitStep(ctx: Ctx, step: string, line: string, code: WorktreeProgress["code"] = "worktree.step") {
  ctx.log.write(`[step] ${line}`)
  ctx.onProgress?.({ phase: "start", code, step, line })
}

export async function git(
  ctx: Ctx,
  cwd: string,
  args: string[],
  step: string,
  options: { quiet?: boolean; cleanup?: boolean; timeoutMs?: number } = {},
): Promise<GitResult> {
  const result = await runCommand({
    cwd,
    argv: ["git", ...args],
    stepKey: step,
    step,
    timeoutMs: options.timeoutMs ?? (options.cleanup ? ctx.timeouts.cleanupTimeoutMs : ctx.timeouts.timeoutMs),
    stallMs: ctx.timeouts.stallMs,
    signal: ctx.signal,
    onProgress: ctx.onProgress,
    log: ctx.log,
    quiet: options.quiet,
    item: ctx.item,
    environmentRoot: ctx.root,
    ...(ctx.metrics ? { metrics: ctx.metrics } : {}),
    ...(ctx.governor ? { governor: ctx.governor } : {}),
    governorLimits: ctx.governorLimits,
  })
  return {
    ok: result.ok,
    code: result.code,
    // Porcelain status is XY-prefixed: trimming the leading space would turn
    // " M docs/roadmap.json" into "M docs/roadmap.json" and corrupt the path.
    stdout: result.stdout.replace(/\r?\n+$/, ""),
    stderr: result.stderr.trim(),
    kind: result.kind,
    timedOut: result.timedOut,
    cancelled: result.cancelled,
    elapsedMs: result.elapsedMs,
    ...(result.error ? { error: result.error } : {}),
  }
}

export function failure(result: GitResult, fallback: string): string {
  if (result.kind === "timeout" || result.kind === "cancelled") return result.error ?? fallback
  return result.stderr || result.stdout || result.error || fallback
}

export function interrupted(result: GitResult): boolean {
  return result.cancelled || result.timedOut || result.kind === "cancelled" || result.kind === "timeout"
}
