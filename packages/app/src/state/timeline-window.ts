/**
 * Retention window for the embedded web client.
 *
 * `SessionTimeline` keeps a `PartView` per part for as long as the tab is open:
 * deltas append text, tool outputs stay attached. A long session therefore pins
 * the same history the terminal TUI pins, and the browser tab grows until it is
 * killed. This module owns the policy; `timeline.ts` owns the state.
 *
 * Numbers intentionally mirror `packages/opencode/src/cli/cmd/tui/context/part-window.ts`:
 * both clients show the same window of history, and a user who switches between
 * them should not see a different cut-off. They are duplicated rather than
 * shared because this package is bundled for the browser and cannot import the
 * Node-side module.
 *
 * Trimming is a projection, never a deletion: the server remains the source of
 * truth and `ControlPlane.loadTimelineMessage` refetches a trimmed message.
 */
import type { PartView, TimelineMessage } from "./timeline-types"

/** Newest messages always keep their bodies (one screen plus the active turn). */
export const TIMELINE_WINDOW_MIN_MESSAGES = 20

/** Per-session budget for retained part bodies: ~32M characters of UTF-16. */
export const TIMELINE_WINDOW_BYTES = 64 * 1024 * 1024

/** Enforcement is amortised over this many newly streamed bytes. */
export const TIMELINE_CHECK_BYTES = 1024 * 1024

/**
 * Deltas are deduplicated by event id so a replay cannot append text twice. The
 * guard set must be bounded too, or it becomes the next unbounded retention.
 */
export const MAX_SEEN_DELTAS = 4096

const NODE_OVERHEAD_BYTES = 16
const MAX_DEPTH = 8

function stringBytes(value: string): number {
  return value.length * 2
}

/** Rough retained size of a JSON-ish value; strings dominate in practice. */
export function valueBytes(value: unknown): number {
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
    for (const [key, item] of Object.entries(node)) total += stringBytes(key) + walk(item, depth + 1)
    return total
  }
  return walk(value, 0)
}

export function estimateViewBytes(view: PartView | undefined): number {
  if (!view) return 0
  return valueBytes(view)
}

export function isViewTrimmed(view: PartView | undefined): boolean {
  return view?.trimmed === true
}

/** Drops a part body while keeping the identity and tool status the UI renders. */
export function trimView(view: PartView): PartView {
  const next: PartView = { ...view, trimmed: true }
  if (view.type === "text" || view.type === "reasoning") next.text = ""
  if (view.type === "tool" && view.tool) {
    next.tool = { ...view.tool, output: "", error: "", input: undefined, metadata: undefined }
  }
  if (view.type === "file" && view.url?.startsWith("data:")) next.url = ""
  return next
}

export type ViewTrimPlan = {
  /** Messages whose bodies must be dropped, oldest first. */
  messageIDs: string[]
  before: number
  after: number
  /** True when the newest window alone exceeds the budget. */
  overBudget: boolean
}

/**
 * Same policy as the terminal client: keep the newest `minMessages` in full,
 * then retain older messages while the whole session — including the small
 * residue a trimmed part still costs — fits `budget`. The cut is a contiguous
 * prefix, so the scrollback never has a gap in the middle that would look like
 * lost data.
 */
export function planViewTrim(input: {
  messages: readonly TimelineMessage[]
  parts: Readonly<Record<string, PartView | undefined>>
  budgetBytes?: number
  minMessages?: number
}): ViewTrimPlan {
  const budget = input.budgetBytes ?? TIMELINE_WINDOW_BYTES
  const minMessages = Math.max(0, input.minMessages ?? TIMELINE_WINDOW_MIN_MESSAGES)
  const count = input.messages.length
  const sizes: number[] = new Array(count)
  const trimmedSizes: number[] = new Array(count)
  let before = 0

  for (let index = 0; index < count; index++) {
    const message = input.messages[index]!
    const views = message.partIDs.map((partID) => input.parts[partID])
    let size = 0
    for (const view of views) size += estimateViewBytes(view)
    sizes[index] = size
    const already = views.length > 0 && views.every(isViewTrimmed)
    trimmedSizes[index] = already ? size : views.reduce((total, view) => total + (view ? estimateViewBytes(trimView(view)) : 0), 0)
    before += size
  }

  let cut = Math.max(0, count - minMessages)
  let retained = 0
  let trimmed = 0
  for (let index = 0; index < count; index++) {
    if (index < cut) trimmed += trimmedSizes[index]!
    else retained += sizes[index]!
  }
  while (cut > 0) {
    const next = cut - 1
    const candidate = retained + sizes[next]! + (trimmed - trimmedSizes[next]!)
    if (candidate > budget) break
    retained += sizes[next]!
    trimmed -= trimmedSizes[next]!
    cut = next
  }

  const messageIDs: string[] = []
  for (let index = 0; index < cut; index++) {
    const message = input.messages[index]!
    const views = message.partIDs.map((partID) => input.parts[partID])
    if (views.length > 0 && views.every(isViewTrimmed)) continue
    messageIDs.push(message.id)
  }
  return { messageIDs, before, after: retained + trimmed, overBudget: retained + trimmed > budget }
}
