/**
 * Deterministic token measurement for the prompt eval.
 *
 * There is no bundled provider vocabulary (tiktoken/cl100k/o200k) in the
 * dependency tree, and bundling one would add megabytes to every install for a
 * number the harness only ever uses *relatively*. The harness therefore uses
 * the same counting method the production budget path uses
 * (`src/util/token.ts` → `Token.estimate`): `round(length / 4)` over the
 * UTF-16 string length.
 *
 * This is an exact, reproducible arithmetic method, not a provider-exact BPE
 * count. Two consequences are stated rather than hidden:
 *  - absolute numbers approximate a real tokenizer (production multiplies by
 *    1.3 before comparing to a provider window);
 *  - every compared number in the eval is produced by the same function, so
 *    deltas and the regression gate are meaningful.
 *
 * Provider-reported usage (when a live runner is injected) is the authoritative
 * exact count and is recorded separately in the report.
 */

import { Token } from "@/util/token"

export namespace PromptTokenizer {
  /** Stable identifier written into every persisted report. */
  export const method = "nocowboy-token-estimate-v1"

  /** Human-readable definition of the method, persisted with the report. */
  export const description =
    "round(UTF-16 string length / 4) — the production Token.estimate used by the overflow/compaction budget path. Deterministic and exact as arithmetic; an approximation of a provider BPE tokenizer."

  export function count(text: string | undefined | null): number {
    if (!text) return 0
    return Token.estimate(text)
  }

  export function countAll(parts: ReadonlyArray<string | undefined | null>): number {
    let total = 0
    for (const part of parts) total += count(part)
    return total
  }
}
