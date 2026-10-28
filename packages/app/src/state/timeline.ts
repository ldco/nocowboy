import type { Part, WireEvent, WithParts } from "../api/types"

export type ToolView = {
  name: string
  status: "pending" | "running" | "completed" | "error"
  title?: string
  input?: Record<string, unknown>
  output?: string
  error?: string
  metadata?: Record<string, unknown>
}

export type PartView = {
  id: string
  messageID: string
  sessionID: string
  type: string
  text?: string
  tool?: ToolView
  files?: string[]
  filename?: string
  url?: string
  mime?: string
}

export type TimelineMessage = {
  id: string
  role: string
  model?: string
  cost?: number
  partIDs: string[]
}

export type TimelineSnapshot = {
  messages: TimelineMessage[]
  parts: Record<string, PartView>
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

  reset() {
    this.#messages = []
    this.#parts = new Map()
    this.#partsView = {}
    this.#seenDeltas = new Set()
  }

  snapshot(): TimelineSnapshot {
    return {
      messages: this.#messages.map((message) => ({ ...message, partIDs: [...message.partIDs] })),
      parts: this.#partsView,
    }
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
      return true
    }

    if (event.type === "message.part.delta") {
      if (properties.field !== "text") return false
      if (typeof properties.partID !== "string" || typeof properties.delta !== "string") return false
      const key = event.id ?? `${event.type}:${properties.partID}:${properties.field}:${properties.delta}`
      if (this.#seenDeltas.has(key)) return false
      this.#seenDeltas.add(key)

      const existing = this.#parts.get(properties.partID)
      if (existing) {
        existing.text = (existing.text ?? "") + properties.delta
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

  #ensureMessage(messageID: string, role: string, partID: string) {
    let message = this.#messages.find((item) => item.id === messageID)
    if (!message) {
      message = { id: messageID, role, partIDs: [] }
      this.#messages.push(message)
    }
    if (!message.partIDs.includes(partID)) message.partIDs.push(partID)
  }
}
