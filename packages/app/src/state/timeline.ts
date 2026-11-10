import type { Part, WireEvent, WithParts } from "../api/types"
import type { PartView, TimelineMessage, ToolView } from "./timeline-types"
// Re-exported so the many existing importers of `state/timeline` keep working
// after the shared model moved to a leaf module (breaks the window<->store cycle).
export type { PartView, TimelineMessage, ToolView } from "./timeline-types"
import {
  MAX_SEEN_DELTAS,
  TIMELINE_CHECK_BYTES,
  estimateViewBytes,
  isViewTrimmed,
  planViewTrim,
  trimView,
  type ViewTrimPlan,
} from "./timeline-window"

export type TimelineSnapshot = {
  messages: TimelineMessage[]
  parts: Record<string, PartView>
  /** Messages whose bodies left the retention window. */
  trimmed: Record<string, true>
}

export function modelLabel(model: { id: string; providerID: string } | undefined): string | undefined {
  if (!model) return undefined
  return `${model.providerID}/${model.id}`
}

function toolView(part: Part): ToolView | undefined {
  if (part.type !== "tool") return undefined
  const state = part.state
  return {
    name: part.tool ?? "tool",
    status: state?.status ?? "pending",
    title: state?.title,
    input: state?.input,
    output: state?.output,
    error: state?.error,
    metadata: state?.metadata,
  }
}

/** Converts a wire part into the flat view the UI renders. Part identity is
 *  always `part.id`; every consumer keys by it. */
export function toPartView(part: Part): PartView {
  const view: PartView = {
    id: part.id,
    messageID: part.messageID,
    sessionID: part.sessionID,
    type: part.type,
  }
  if (part.type === "text" || part.type === "reasoning") view.text = part.text ?? ""
  if (part.type === "tool") view.tool = toolView(part)
  if (part.type === "patch") view.files = part.files ?? []
  if (part.type === "file") {
    view.filename = part.filename
    view.url = part.url
    view.mime = part.mime
  }
  return view
}

/**
 * Pure reducer for one open session.
 *
 * Every mutation is keyed by part id, so an event replay or a refetch can never
 * append the same text twice: `message.part.updated` replaces the part,
 * `message.part.delta` is guarded by the stable bus event id, and `hydrate`
 * rebuilds the timeline while skipping an already-seen part id.
 */
export class SessionTimeline {
  #messages: TimelineMessage[] = []
  #parts = new Map<string, PartView>()
  // The view object is mutated in place; every delta produces a new top-level
  // snapshot, so Solid re-renders without copying every part (and every tool
  // output) on each token.
  #partsView: Record<string, PartView> = {}
  #seenDeltas = new Set<string>()
  // Insertion order of `#seenDeltas`, so the dedupe guard is bounded too: it
  // is the same class of unbounded retention as the part store.
  #deltaOrder: string[] = []
  #trimmed = new Set<string>()
  #pendingBytes = 0

  reset() {
    this.#messages = []
    this.#parts = new Map()
    this.#partsView = {}
    this.#seenDeltas = new Set()
    this.#deltaOrder = []
    this.#trimmed = new Set()
    this.#pendingBytes = 0
  }

  snapshot(): TimelineSnapshot {
    return {
      messages: this.#messages.map((message) => ({ ...message, partIDs: [...message.partIDs] })),
      parts: this.#partsView,
      trimmed: this.#trimmedRecord(),
    }
  }

  #trimmedRecord(): Record<string, true> {
    const record: Record<string, true> = {}
    for (const messageID of this.#trimmed) record[messageID] = true
    return record
  }

  /** Server truth after open/refetch. Replaces text with the complete part, so
   *  a reconnected client cannot keep a truncated streamed prefix. */
  hydrate(messages: WithParts[]) {
    const nextMessages: TimelineMessage[] = []
    const nextParts = new Map<string, PartView>()

    for (const message of messages) {
      const partIDs: string[] = []
      for (const part of message.parts ?? []) {
        if (!part.id || nextParts.has(part.id)) continue
        nextParts.set(part.id, toPartView(part))
        partIDs.push(part.id)
      }
      nextMessages.push({
        id: message.info.id,
        role: message.info.role,
        model: message.info.providerID && message.info.modelID
          ? `${message.info.providerID}/${message.info.modelID}`
          : undefined,
        cost: message.info.cost,
        partIDs,
      })
    }

    this.#messages = nextMessages
    this.#parts = nextParts
    this.#partsView = Object.fromEntries(nextParts)
    this.#trimmed = new Set()
    this.#pendingBytes = 0
  }

  apply(event: WireEvent): boolean {
    const properties = event.properties

    if (event.type === "message.updated") {
      const info = properties.info
      if (!info || typeof info.id !== "string") return false
      let message = this.#messages.find((item) => item.id === info.id)
      if (!message) {
        message = { id: info.id, role: info.role ?? "assistant", partIDs: [] }
        this.#messages.push(message)
      }
      message.role = info.role ?? message.role
      if (typeof info.providerID === "string" && typeof info.modelID === "string") {
        message.model = `${info.providerID}/${info.modelID}`
      }
      if (typeof info.cost === "number") message.cost = info.cost
      return true
    }

    if (event.type === "message.part.updated") {
      const part = properties.part as Part | undefined
      if (!part || typeof part.id !== "string") return false
      const view = toPartView(part)
      this.#parts.set(view.id, view)
      this.#partsView[view.id] = view
      this.#ensureMessage(view.messageID, "assistant", view.id)
      this.#noteBytes(view.messageID, estimateViewBytes(view))
      return true
    }

    if (event.type === "message.part.delta") {
      if (properties.field !== "text") return false
      if (typeof properties.partID !== "string" || typeof properties.delta !== "string") return false
      const key = event.id ?? `${event.type}:${properties.partID}:${properties.field}:${properties.delta}`
      if (this.#seenDeltas.has(key)) return false
      this.#seenDeltas.add(key)
      this.#deltaOrder.push(key)
      if (this.#deltaOrder.length > MAX_SEEN_DELTAS) {
        const oldest = this.#deltaOrder.shift()
        if (oldest !== undefined) this.#seenDeltas.delete(oldest)
      }

      const existing = this.#parts.get(properties.partID)
      if (existing) {
        existing.text = (existing.text ?? "") + properties.delta
        this.#noteBytes(existing.messageID, properties.delta.length * 2)
        return true
      }
      if (typeof properties.messageID !== "string" || typeof properties.sessionID !== "string") return false
      const placeholder: PartView = {
        id: properties.partID,
        messageID: properties.messageID,
        sessionID: properties.sessionID,
        type: "text",
        text: properties.delta,
      }
      this.#parts.set(properties.partID, placeholder)
      this.#partsView[properties.partID] = placeholder
      this.#ensureMessage(properties.messageID, "assistant", properties.partID)
      return true
    }

    if (event.type === "message.part.removed") {
      const partID = properties.partID
      if (typeof partID !== "string") return false
      this.#parts.delete(partID)
      delete this.#partsView[partID]
      for (const message of this.#messages) {
        message.partIDs = message.partIDs.filter((id) => id !== partID)
      }
      return true
    }

    if (event.type === "message.removed") {
      const messageID = properties.messageID
      if (typeof messageID !== "string") return false
      const message = this.#messages.find((item) => item.id === messageID)
      if (!message) return false
      for (const partID of message.partIDs) {
        this.#parts.delete(partID)
        delete this.#partsView[partID]
      }
      this.#messages = this.#messages.filter((item) => item.id !== messageID)
      return true
    }

    return false
  }

  /**
   * Applies the retention window. Returns the plan (kept for the caller's
   * logging and for tests); the store itself is updated in place so Solid sees
   * the same objects it already holds for the retained parts.
   */
  trim(input: { budgetBytes?: number; minMessages?: number } = {}): ViewTrimPlan {
    const plan = planViewTrim({ messages: this.#messages, parts: this.#partsView, ...input })
    if (plan.messageIDs.length === 0) return plan
    for (const messageID of plan.messageIDs) {
      const message = this.#messages.find((item) => item.id === messageID)
      if (!message) continue
      for (const partID of message.partIDs) {
        const view = this.#parts.get(partID)
        if (!view || isViewTrimmed(view)) continue
        const next = trimView(view)
        this.#parts.set(partID, next)
        this.#partsView[partID] = next
      }
      this.#trimmed.add(messageID)
    }
    return plan
  }

  /** Bytes the client currently retains for this session. */
  retainedBytes(): number {
    let total = 0
    for (const message of this.#messages) {
      for (const partID of message.partIDs) total += estimateViewBytes(this.#parts.get(partID))
    }
    return total
  }

  isTrimmed(messageID: string): boolean {
    return this.#trimmed.has(messageID)
  }

  /** Test seam: the dedupe guard must stay bounded as well. */
  seenDeltaCount(): number {
    return this.#seenDeltas.size
  }

  /**
   * Puts one refetched message back in full. The server is the source of truth,
   * so the restored parts replace whatever the window left behind.
   */
  hydrateMessage(message: WithParts): boolean {
    if (!message?.info?.id) return false
    const parts = message.parts ?? []
    const partIDs: string[] = []
    for (const part of parts) {
      if (!part?.id) continue
      const view = toPartView(part)
      this.#parts.set(view.id, view)
      this.#partsView[view.id] = view
      partIDs.push(view.id)
    }
    const existing = this.#messages.find((item) => item.id === message.info.id)
    if (existing) existing.partIDs = partIDs
    else this.#messages.push({ id: message.info.id, role: message.info.role, partIDs })
    this.#trimmed.delete(message.info.id)
    return true
  }

  #noteBytes(messageID: string, bytes: number): void {
    if (bytes <= 0) return
    this.#pendingBytes += bytes
    if (this.#pendingBytes < TIMELINE_CHECK_BYTES) return
    this.#pendingBytes = 0
    this.trim()
  }

  #ensureMessage(messageID: string, role: string, partID: string) {
    let message = this.#messages.find((item) => item.id === messageID)
    if (!message) {
      message = { id: messageID, role, partIDs: [] }
      this.#messages.push(message)
    }
    if (!message.partIDs.includes(partID)) message.partIDs.push(partID)
  }
}
