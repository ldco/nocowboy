import { runCommand } from "../worktree-runner"
import type { VerifyCommandResult } from "../merge-artifact"
import type { Ctx } from "../task-worktree-git"

/** Green with its results, or a failure that carries the evidence. */
export type VerifyRun = { ok: true; results: VerifyCommandResult[] } | VerifyRunFailure

export interface VerifyRunFailure {
  ok: false
  error: string
  output?: string
  cancelled?: boolean
  timedOut?: boolean
  results: VerifyCommandResult[]
}

/**
 * Run verify commands in the worktree. Every result is recorded (command, exit
 * code, duration) so `finish` can write the proof and so a retry on the same
 * tree can reuse a green run instead of executing it again.
 *
 * `--no-verify` is deliberately absent here: this IS the verification gate, and
 * its output is streamed so the user can see what is running.
 */
export async function runVerify(
  ctx: Ctx,
  directory: string,
  commands: Array<{ cmd: string }>,
): Promise<VerifyRun> {
  const results: VerifyCommandResult[] = []
  for (const { cmd } of commands) {
    const result = await runCommand({
      cwd: directory,
      argv: ["bash", "-lc", cmd],
      stepKey: "verify",
      step: `Проверка: ${cmd}`,
      timeoutMs: ctx.timeouts.verifyTimeoutMs,
      stallMs: ctx.timeouts.stallMs,
      signal: ctx.signal,
      onProgress: ctx.onProgress,
      log: ctx.log,
      item: ctx.item,
      environmentRoot: ctx.root,
      ...(ctx.metrics ? { metrics: ctx.metrics } : {}),
      ...(ctx.governor ? { governor: ctx.governor } : {}),
      governorLimits: ctx.governorLimits,
    })
    results.push({ cmd, exit: result.code ?? (result.ok ? 0 : 1), duration_ms: result.elapsedMs })
    if (result.ok) continue
    if (result.cancelled) {
      return {
        ok: false,
        error: `Операция отменена во время проверки: ${cmd}. Worktree и ветка сохранены; слияние не выполнялось.`,
        cancelled: true,
        results,
      }
    }
    if (result.timedOut) {
      return {
        ok: false,
        error: [
          `Проверка превысила время ожидания (${Math.round(ctx.timeouts.verifyTimeoutMs / 1000)}с): ${cmd}`,
          "Worktree и ветка сохранены; слияние не выполнялось.",
          result.error ?? "",
        ]
          .filter(Boolean)
          .join("\n"),
        timedOut: true,
        results,
      }
    }
    const output = `${result.stdout}\n${result.stderr}`.trim()
    const tail = output.split("\n").slice(-30).join("\n")
    return {
      ok: false,
      output,
      results,
      error: [
        `verification failed in the worktree: ${cmd}`,
        tail ? `\n${tail}` : "",
        "\nThe task branch is untouched; fix it, verify again, then finish.",
      ].join(""),
    }
  }
  return { ok: true, results }
}
