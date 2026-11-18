// Watching a spawned verifier to its exit: pipes, deadline, cancellation.

import { killTree, liveVerifiers, registerVerifier, unregisterVerifier } from "./verifier-registry"

/** The abort reason as text, so an interrupted audit can name its cause. */
export function abortReason(signal: AbortSignal | undefined): string {
  const reason: unknown = signal?.reason
  if (typeof reason === "string" && reason.trim().length > 0) return reason
  if (reason instanceof Error && reason.message) return reason.message
  return "cancelled"
}

export interface VerifierRunResult {
  ok: boolean
  code: number
  timedOut: boolean
  cancelled: boolean
  /** Why this run produced no verdict (cancel signal, timeout, or exit signal). */
  cancelReason: string
  /** stdout and stderr separately: stderr is not a verdict (see `run`). */
  stdout: string
  stderr: string
  /** Combined stdout + stderr, kept for display and back-compat. */
  output: string
  durationMs: number
}

/** Stream a child pipe into `input.onOutput` and the matching accumulator. */
async function readStream(
  stream: ReadableStream<Uint8Array> | undefined,
  onChunk: (chunk: string) => void,
  onOutput: ((chunk: string) => void) | undefined,
): Promise<void> {
  if (!stream) return
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = decoder.decode(value, { stream: true })
      if (!chunk) continue
      onChunk(chunk)
      try {
        onOutput?.(chunk)
      } catch {
        // A UI callback must never break the audit.
      }
    }
  } catch {
    // A killed child closes its pipes abruptly; expected on timeout/cancel.
  }
}

/** The watch state a verifier run carries out of its process lifetime. */
interface VerifierWatch {
  code: number
  timedOut: boolean
  cancelled: boolean
  cancelReason: string
  stdout: string
  stderr: string
}

/** Wait for the process to exit, honouring the deadline and the abort signal. */
export async function watchVerifier(
  proc: ReturnType<typeof Bun.spawn>,
  input: { root: string; command: string; timeoutMs: number; signal?: AbortSignal; onOutput?: (chunk: string) => void },
): Promise<VerifierWatch> {
  // Register the group on disk so a process that dies without running a
  // handler (SIGKILL, hard restart) leaves a reapable record behind.
  const record = registerVerifier(proc, input.command, input.root)
  let timedOut = false
  let cancelled = false
  // The reason is carried out of the run: "the audit was interrupted" without a
  // cause is what made the PM4 spin indistinguishable from a hang.
  let cancelReason = ""
  const stop = () => {
    killTree(proc)
  }
  const timer = setTimeout(() => {
    timedOut = true
    cancelReason = `timeout after ${input.timeoutMs}ms`
    stop()
  }, input.timeoutMs)
  const onAbort = () => {
    cancelled = true
    cancelReason = abortReason(input.signal)
    stop()
  }
  input.signal?.addEventListener("abort", onAbort, { once: true })
  // Read both pipes as they fill instead of buffering until exit: the roadmap
  // verifier can run for many minutes, and a silent tool row is indistinguishable
  // from a hang (the 2026-11-04 incident).
  let stdout = ""
  let stderr = ""
  const [code] = await Promise.all([
    proc.exited,
    readStream(
      proc.stdout as ReadableStream<Uint8Array> | undefined,
      (chunk) => {
        stdout += chunk
      },
      input.onOutput,
    ),
    readStream(
      proc.stderr as ReadableStream<Uint8Array> | undefined,
      (chunk) => {
        stderr += chunk
      },
      input.onOutput,
    ),
  ]).finally(() => {
    liveVerifiers.delete(proc)
    unregisterVerifier(record?.pgid)
  })
  clearTimeout(timer)
  input.signal?.removeEventListener("abort", onAbort)
  // 128+n is a signal kill: the shell reports the signal, not a verdict.
  if (!cancelReason && code > 128 && code <= 192) cancelReason = `signal ${code - 128}`
  return { code, timedOut, cancelled, cancelReason, stdout, stderr }
}
