/**
 * In-memory retention for the TUI part store.
 *
 * The TUI keeps a part array for every message it has seen and grows it for the
 * whole lifetime of the process: `message.part.delta` appends text, tool parts
 * carry `state.output`. A six-hour session accumulates thousands of live parts,
 * and the harness scope then has to SIGTERM the process at 85% of its cap.
 *
 * This module decides what the *client* is allowed to keep. Trimming is a
 * projection, never a deletion: the server is the source of truth, a trimmed
 * message keeps its ids and structure, and `Sync.parts.ensure(messageID)`
 * refetches the bodies on demand. `part.state.output` on disk is history and is
 * never cleared here — `message-v2` already hides compacted output from the
 * model context, so the persisted copy is UI history only.
 */

import type { Part } from "@nocowboy/sdk/v2"

/**
 * The newest messages always keep their bodies. One screen of assistant turns
 * plus the active turn's tool calls fit in this window, so scrolling normally
 * never touches a trimmed message.
 */
export const PART_WINDOW_MIN_MESSAGES = 20

/**
 * Per-session budget for retained part bodies. 64 MiB of UTF-16 text is ~32M
 * characters — far more than a terminal can show — and the rest of the history
 * lives on the server.
 */
export const PART_WINDOW_BYTES = 64 * 1024 * 1024

/**
 * Enforcement is amortised: the estimator walks the retained parts once per
 * this many new bytes, so a 64 MiB window costs a 64 MiB walk per 1 MiB of
 * streamed text (1/64 overhead) instead of one walk per token.
 */
export const PART_WINDOW_CHECK_BYTES = 1024 * 1024

/** Marker set on a part whose body was dropped from the client store. */
export const TRIMMED = "trimmed" as const

export type TrimmedPart = Part & { [TRIMMED]?: true }

const NODE_OVERHEAD_BYTES = 16
const MAX_DEPTH = 8

/** UTF-16 size of a string, which is what a JS string occupies in memory. */
function stringBytes(value: string): number {
  return value.length * 2
}

/**
 * Rough retained size of an arbitrary JSON-ish value.
 *
 * Only strings dominate; numbers/booleans are charged a fixed width so a
 * million-element array of numbers still moves the meter. The depth cap and the
 * seen-set exist to survive cyclic metadata without hanging the UI thread.
 */
export function estimateValueBytes(value: unknown): number {
  const seen = new WeakSet<object>()
  const walk = (node: unknown, depth: number): number => {
    if (typeof node === "string") return stringBytes(node)
    if (typeof node === "number" || typeof node === "bigint") return 8
    if (typeof node === "boolean") return 4
    if (node === null || node === undefined) return 0
    if (typeof node === "function" || typeof node === "symbol") return 0
    if (depth >= MAX_DEPTH) return NODE_OVERHEAD_BYTES
    if (typeof node !== "object") return 0
    if (seen.has(node)) return 0
    seen.add(node)
    if (Array.isArray(node)) {
      let total = NODE_OVERHEAD_BYTES
      for (const item of node) total += walk(item, depth + 1)
      return total
    }
    let total = NODE_OVERHEAD_BYTES
    for (const [key, item] of Object.entries(node)) {
      total += stringBytes(key) + walk(item, depth + 1)
    }
    return total
  }
  return walk(value, 0)
}

export function estimatePartBytes(part: Part): number {
  return estimateValueBytes(part)
}

export function estimatePartsBytes(parts: readonly Part[]): number {
  let total = 0
  for (const part of parts) total += estimatePartBytes(part)
  return total
}

export function isPartTrimmed(part: Part): boolean {
  return (part as TrimmedPart)[TRIMMED] === true
}

export function isMessageTrimmed(parts: readonly Part[] | undefined): boolean {
  if (!parts || parts.length === 0) return false
  return parts.every(isPartTrimmed)
}

/**
 * Drops the body of one part while keeping everything the renderer needs to
 * show its shape (id, type, tool name, status, title, timing).
 *
 * Text and tool output are the bulk of a session. A data: URL is the same bulk
 * inlined into a file part, so it is dropped too; a path-like URL is kept.
 */
export function trimPart(part: Part): Part {
  const marked = (next: Record<string, unknown>): Part => ({ ...next, trimmed: true }) as unknown as Part
  switch (part.type) {
    case "text":
    case "reasoning":
      return marked({ ...part, text: "", metadata: undefined })
    case "tool": {
      const state = part.state
      if (state.status === "completed") {
        return marked({
          ...part,
          metadata: undefined,
          state: { ...state, output: "", attachments: undefined, metadata: {} },
        })
      }
      if (state.status === "error") {
        return marked({ ...part, metadata: undefined, state: { ...state, error: "", metadata: undefined } })
      }
      return marked({ ...part })
    }
    case "file": {
      const source = part.source
      return marked({
        ...part,
        url: part.url.startsWith("data:") ? "" : part.url,
        source: source ? { ...source, text: { ...source.text, value: "" } } : undefined,
      })
    }
    default:
      return part
  }
}

export function trimParts(parts: readonly Part[]): Part[] {
  return parts.map(trimPart)
}

export type TrimPlan = {
  /** Messages whose bodies must be dropped, oldest first. */
  messageIDs: string[]
  /** Retained bytes before trimming. */
  before: number
  /** Retained bytes the store holds if this plan is applied. */
  after: number
  /** True when the newest window alone exceeds the budget; nothing older can help. */
  overBudget: boolean
}

/**
 * Decides which messages leave the window.
 *
 * The newest `minMessages` are always retained in full: they are what the user
 * is looking at. Older messages are kept while the session (including the small
 * residue a trimmed part still costs) fits `budget`; the first message that does
 * not fit, and every message older than it, is trimmed. Trimming the whole tail
 * instead of only the overflowing message is deliberate — a gap in the middle of
 * the scrollback would be indistinguishable from data loss.
 *
 * A trimmed part is not free: it keeps its id, type and tool identity. That
 * residue is counted before the plan is applied, otherwise a session of thousands
 * of tiny messages would stay over budget while claiming to be under it.
 *
 * Already-trimmed messages are not re-reported, so a plan can be applied
 * repeatedly without scheduling busy work.
 */
export function planTrim(input: {
  messages: readonly { id: string }[]
  parts: Readonly<Record<string, readonly Part[] | undefined>>
  budgetBytes?: number
  minMessages?: number
}): TrimPlan {
  const budget = input.budgetBytes ?? PART_WINDOW_BYTES
  const minMessages = Math.max(0, input.minMessages ?? PART_WINDOW_MIN_MESSAGES)
  const count = input.messages.length
  const sizes: number[] = []
  const trimmedSizes: number[] = []
  let before = 0
  for (const message of input.messages) {
    const parts = input.parts[message.id] ?? []
    const size = estimatePartsBytes(parts)
    sizes.push(size)
    trimmedSizes.push(isMessageTrimmed(parts) ? size : estimatePartsBytes(trimParts(parts)))
    before += size
  }

  // Start with the mandatory window, then grow it backwards while it fits.
  let cut = Math.max(0, count - minMessages)
  let retained = 0
  let trimmed = 0
  for (let index = 0; index < count; index++) {
    const size = sizes[index] ?? 0
    const trimmedSize = trimmedSizes[index] ?? 0
    if (index < cut) trimmed += trimmedSize
    else retained += size
  }
  while (cut > 0) {
    const next = cut - 1
    const size = sizes[next] ?? 0
    const trimmedSize = trimmedSizes[next] ?? 0
    const candidate = retained + size + (trimmed - trimmedSize)
    if (candidate > budget) break
    retained += size
    trimmed -= trimmedSize
    cut = next
  }

  const messageIDs: string[] = []
  for (let index = 0; index < cut; index++) {
    const message = input.messages[index]
    if (!message) continue
    if (isMessageTrimmed(input.parts[message.id])) continue
    messageIDs.push(message.id)
  }
  return { messageIDs, before, after: retained + trimmed, overBudget: retained + trimmed > budget }
}

/**
 * Ids of trimmed messages whose row currently intersects the viewport.
 *
 * Pure so the scroll-into-view policy is testable without a renderer: the
 * caller passes the row geometry it already has (`ScrollBoxRenderable` children
 * expose `id`, `y` and `height`). Returning only trimmed ids keeps the caller's
 * refetch loop O(visible rows) instead of O(messages).
 */
/** Minimum spacing between two refetch attempts for the same message. */
export const REFETCH_RETRY_MS = 5_000

/**
 * Picks the subset of visible trimmed ids worth a refetch right now.
 *
 * A scroll can emit a frame per row and a trimmed row stays visible for the
 * whole gesture, so the caller must not fire one request per id per frame. The
 * attempt map is the caller's memory of the last request for an id: an id is
 * returned at most once per `retryMs`, and a failed refetch is retried only after
 * the window instead of stampeding the server on every frame.
 */
export function dueRefetches(input: {
  ids: readonly string[]
  attempts: Map<string, number>
  now: number
  retryMs?: number
}): string[] {
  const retry = input.retryMs ?? REFETCH_RETRY_MS
  const due: string[] = []
  for (const id of input.ids) {
    const last = input.attempts.get(id)
    if (last !== undefined && input.now - last < retry) continue
    input.attempts.set(id, input.now)
    due.push(id)
  }
  return due
}

export function visibleTrimmedIDs(input: {
  rows: readonly { id?: string; y: number; height: number }[]
  viewportTop: number
  viewportHeight: number
  trimmed: Readonly<Record<string, true | undefined>>
}): string[] {
  const bottom = input.viewportTop + input.viewportHeight
  const ids: string[] = []
  for (const row of input.rows) {
    if (!row.id) continue
    if (input.trimmed[row.id] !== true) continue
    if (row.y + row.height < input.viewportTop) continue
    if (row.y > bottom) continue
    ids.push(row.id)
  }
  return ids
}
