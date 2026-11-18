/**
 * One-line progress for a verifier that can run for minutes.
 *
 * The line is a value, not a side effect: the caller keeps ONE part and replaces
 * its text, so a 200-event verifier never floods the session with rows. It names
 * the running command and the elapsed time, because "Проверка идёт 4:12" is the
 * difference between a slow build and a hang.
 */
import type { WorktreeProgress } from "./worktree-runner"

export const VERIFY_PROGRESS_CODE = "verify"

function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return minutes > 0 ? `${minutes}:${String(seconds).padStart(2, "0")}` : `${seconds} с`
}

/** The command a progress event belongs to, if the event carries one. */
export function verifyCommand(event: WorktreeProgress): string | undefined {
  if (event.command) return event.command
  if (event.step?.startsWith("Проверка: ")) return event.step.slice("Проверка: ".length)
  return undefined
}

/**
 * The single line to show for `event`, or undefined when the event is not part
 * of the verifier (rebase, merge, cleanup keep their own report lines).
 */
export function verifyProgressLine(event: WorktreeProgress, elapsedMs: number): string | undefined {
  const command = verifyCommand(event)
  if (!command) return undefined
  const elapsed = clock(elapsedMs)
  if (event.phase === "timeout")
    return `Проверка превысила таймаут (${clock(event.timeoutMs ?? elapsedMs)}): ${command}. Worktree и ветка сохранены.`
  if (event.phase === "done" || event.phase === "error")
    return event.phase === "done" ? `Проверка завершена (${elapsed}): ${command}` : `Проверка провалилась (${elapsed}): ${command}`
  if (event.phase === "stall") return `Проверка молчит ${clock(event.idleMs ?? 0)}: ${command}`
  return `Проверка идёт ${elapsed}: ${command}`
}
