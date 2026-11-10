/**
 * Pure scan for the context prune.
 *
 * `SessionCompaction.prune` used to call `session.messages()` — which
 * materialises every message and part of the session into one array — on every
 * turn, just to walk it backwards until it found the summary or the already
 * compacted boundary. On a long session that allocation is the per-turn cost
 * that pushes the process into the harness scope's soft limit.
 *
 * The scan below is the same walk over one page at a time: the caller reads
 * backwards with `MessageV2.page`, feeds each page here, and stops as soon as
 * the scan reports `done` (a boundary) or `budget` (the per-call work cap).
 * Repeat calls converge: pruning the oldest output first is idempotent.
 */
import type { MessageV2 } from "./message-v2"

/** Tools whose output is never pruned. */
export const PRUNE_PROTECTED_TOOLS: readonly string[] = ["skill"]

/**
 * Per-call work budget. Prune used to consume the whole history in one call;
 * capping it bounds the memory and time of one turn while still making progress
 * (the next turn prunes the next batch).
 */
export const PRUNE_MAX_TOKENS = 200_000

export type PruneScan = {
  /** User messages seen so far, newest first. */
  turns: number
  /** Estimated tokens of tool output scanned. */
  total: number
  /** Estimated tokens that will be pruned. */
  pruned: number
  /** A boundary was reached (summary or already-compacted part). */
  done: boolean
  /** The per-call work budget was spent; another call continues older history. */
  budget: boolean
}

export function initialPruneScan(): PruneScan {
  return { turns: 0, total: 0, pruned: 0, done: false, budget: false }
}

/**
 * Scans one page (messages in chronological order, as `MessageV2.page`
 * returns them) newest message first, and returns the tool parts that are now
 * older than the protected window.
 *
 * The first two turns are always protected together with `PRUNE_PROTECT`
 * tokens: they are what the model is still working with. A summary or an
 * already-compacted part marks the end of prunable history, exactly as before —
 * the boundary check happens before the part is even estimated, so the scan
 * never silently jumps over it.
 */
export function scanPrunePage(input: {
  messages: readonly MessageV2.WithParts[]
  scan: PruneScan
  protect: number
  estimate: (text: string) => number
  maxTokens?: number
  protectedTools?: readonly string[]
}): { targets: MessageV2.ToolPart[]; scan: PruneScan } {
  const scan: PruneScan = { ...input.scan }
  const targets: MessageV2.ToolPart[] = []
  const protectedTools = input.protectedTools ?? PRUNE_PROTECTED_TOOLS
  const maxTokens = input.maxTokens ?? PRUNE_MAX_TOKENS

  outer: for (let messageIndex = input.messages.length - 1; messageIndex >= 0; messageIndex--) {
    const message = input.messages[messageIndex]
    if (!message) continue
    if (message.info.role === "user") scan.turns++
    if (scan.turns < 2) continue
    if (message.info.role === "assistant" && message.info.summary) {
      scan.done = true
      break outer
    }
    for (let partIndex = message.parts.length - 1; partIndex >= 0; partIndex--) {
      const part = message.parts[partIndex]
      if (!part) continue
      if (part.type !== "tool") continue
      if (part.state.status !== "completed") continue
      if (protectedTools.includes(part.tool)) continue
      if (part.state.time.compacted) {
        scan.done = true
        break outer
      }
      const estimate = input.estimate(part.state.output)
      scan.total += estimate
      if (scan.total <= input.protect) continue
      scan.pruned += estimate
      targets.push(part)
      if (scan.pruned >= maxTokens) {
        scan.budget = true
        break outer
      }
    }
  }
  return { targets, scan }
}
