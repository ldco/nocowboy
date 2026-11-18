// Running one verifier command as a detached, tracked process group.

import { sharedHeavyGovernor } from "@/nocowboy/governor/heavy"
import { installVerifierReaper } from "./verifier-reap"
import { abortReason, watchVerifier, type VerifierRunResult } from "./verifier-process"

export { abortReason }

export async function runVerifier(input: {
  root: string
  command: string
  timeoutMs: number
  signal?: AbortSignal
  /** Streams verifier output as it arrives, so a long audit is never silent. */
  onOutput?: (chunk: string) => void
}): Promise<VerifierRunResult> {
  const started = Date.now()
  const shell = process.platform === "win32" ? ["cmd", "/c", input.command] : ["bash", "-lc", input.command]
  if (input.signal?.aborted) {
    return {
      ok: false,
      code: 1,
      timedOut: false,
      cancelled: true,
      cancelReason: abortReason(input.signal),
      stdout: "",
      stderr: "",
      output: "cancelled before start",
      durationMs: 0,
    }
  }
  // Audit verifiers are heavy: they must share the global heavy-command slots
  // with tests and typechecks instead of adding one more saturating process.
  const permit = await sharedHeavyGovernor().acquire({
    command: input.command,
    ...(input.signal ? { signal: input.signal } : {}),
  })
  try {
    installVerifierReaper()
    const proc = Bun.spawn(shell, {
      cwd: input.root,
      stdout: "pipe",
      stderr: "pipe",
      detached: process.platform !== "win32",
    })
    const watch = await watchVerifier(proc, input)
    const { code, timedOut, cancelled, cancelReason, stdout, stderr } = watch
    return {
      ok: code === 0 && !timedOut && !cancelled,
      code,
      timedOut,
      cancelled,
      cancelReason,
      stdout,
      stderr,
      output: `${stdout}\n${stderr}`.trim(),
      durationMs: Date.now() - started,
    }
  } finally {
    permit.release()
  }
}
