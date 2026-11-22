// One verifier verdict, served from the strongest valid proof available.

import { FLAKE_MARKER } from "@/nocowboy/roadmap/failure-causes"
import { codeTree, readProof, reusable, writeProof } from "@/nocowboy/roadmap/verify-proof-cache"
import type { VerifierRunResult } from "./verifier-process"
import { runVerifier } from "./verifier-run"

export interface Verdict {
  result: VerifierRunResult
  /** Served instead of executed: a wave-local hit or a stored proof for this tree. */
  cached: boolean
  /** The failure is not evidence against the item: this command already failed on this tree. */
  flake: boolean
}

/** Where the verdict came from, for the failure text and the progress line. */
function servedFrom(entry: { at: string } | undefined): string {
  return entry?.at ? `proved on this tree at ${entry.at}` : "proved on this tree"
}

/**
 * Resolve one command to a verdict.
 *
 * Order: the wave-local cache (identical commands once per wave), then the
 * persistent proof for this code tree, then a real run. A stored failure is
 * never served — a failing command is retried until the code changes — but it is
 * kept, because a second failure on the same tree is a flake, not a new defect.
 */
export async function verdictFor(input: {
  root: string
  command: string
  timeoutMs: number
  signal?: AbortSignal
  onOutput?: (chunk: string) => void
  /** Visible reuse: a cached proof is reported, never silently green. */
  onProgress?: (line: string) => void
  cache?: Map<string, VerifierRunResult>
}): Promise<Verdict> {
  const wave = input.cache?.get(input.command)
  if (wave) return { result: wave, cached: true, flake: false }
  const tree = codeTree(input.root)
  const stored = tree ? readProof(input.root, tree, input.command) : undefined
  // Counted before the reuse check, so the negative branch keeps its type.
  const priorFailures =
    stored && !stored.verdict.ok && !stored.verdict.timedOut && !stored.verdict.cancelled ? stored.failStreak : 0
  if (reusable(stored)) {
    input.onProgress?.(`⟳ ${servedFrom(stored)}: ${input.command}\n`)
    input.cache?.set(input.command, stored.verdict)
    return { result: stored.verdict, cached: true, flake: false }
  }
  const result = await runVerifier({
    root: input.root,
    command: input.command,
    timeoutMs: input.timeoutMs,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.onOutput ? { onOutput: input.onOutput } : {}),
  })
  input.cache?.set(input.command, result)
  if (!tree) return { result, cached: false, flake: false }
  const failStreak = result.ok ? 0 : priorFailures + 1
  writeProof(input.root, {
    tree,
    command: input.command,
    at: new Date().toISOString(),
    verdict: result,
    failStreak,
  })
  return { result, cached: false, flake: !result.ok && failStreak >= 2 }
}

/** The line a flake adds to its failure text, so the classifier sees it. */
export function flakeNote(): string {
  return `${FLAKE_MARKER} and the code did not change — a retry cannot differ`
}
