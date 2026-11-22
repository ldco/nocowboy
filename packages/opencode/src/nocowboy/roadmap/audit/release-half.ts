// The project gate: every `release`-tier proof, run once per completion audit.

import { releaseProofs } from "@/nocowboy/roadmap/verify-tier"
import { tail } from "./paths"
import type { VerifierRunResult } from "./verifier-process"
import { verdictFor } from "./verifier-cached"
import { abortReason } from "./verifier-run"

export interface ReleaseGate {
  /** Distinct project-wide proofs in the union (0 when no feature declares one). */
  commands: number
  /** Set when the gate did not pass; a failing gate must promote nothing. */
  failure?: string
  cancelled: boolean
}

/**
 * Run the union of every feature's `release` directives, once.
 *
 * This is the half that makes tiers pay off: PM4 declared the same eleven
 * project-wide commands on five items, so the audit ran them five times. Here
 * they run once, and a stored proof for the same code tree is reused
 * (ADR-031 D1/D2).
 *
 * A failure is scope-wide, not an item's: it names the command and the features
 * that declared it, and the wave stops before promoting anything.
 */
export async function releaseGate(input: {
  root: string
  features: readonly unknown[]
  timeoutMs: number
  signal?: AbortSignal
  onOutput?: (chunk: string) => void
  onProgress?: (line: string) => void
  cache?: Map<string, VerifierRunResult>
}): Promise<ReleaseGate> {
  const proofs = releaseProofs(input.features)
  if (proofs.length === 0) return { commands: 0, cancelled: false }
  input.onProgress?.(`▶ release gate: ${proofs.length} project-wide proof(s), run once\n`)
  let commands = 0
  for (const proof of proofs) {
    if (input.signal?.aborted) {
      return { commands, cancelled: true, failure: `release gate interrupted: ${abortReason(input.signal)}` }
    }
    const { result } = await verdictFor({
      root: input.root,
      command: proof.cmd,
      timeoutMs: input.timeoutMs,
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.onOutput ? { onOutput: input.onOutput } : {}),
      ...(input.onProgress ? { onProgress: input.onProgress } : {}),
      ...(input.cache ? { cache: input.cache } : {}),
    })
    commands += 1
    if (result.cancelled) {
      return { commands, cancelled: true, failure: `release gate interrupted: ${result.cancelReason || "no verdict"}` }
    }
    if (result.ok) continue
    return {
      commands,
      cancelled: false,
      // Never a `FAIL <id>` line: the gate is scope-wide, and an id here would be
      // read by `parseFailedIds` as a feature that needs a repair plan.
      failure: [
        `release gate failed: ${proof.cmd}`,
        `exit: ${result.code}${result.timedOut ? " (timeout)" : ""}`,
        `declared by: ${proof.declaredBy.join(", ")}`,
        tail(result.output, 40),
      ].join("\n"),
    }
  }
  return { commands, cancelled: false }
}
