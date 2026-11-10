/**
 * Data model shared by the timeline store and its retention window.
 *
 * Types only: `timeline.ts` (the store) and `timeline-window.ts` (the policy)
 * both need this shape, and the policy must not depend on the store — a
 * `timeline-window -> timeline -> timeline-window` cycle is exactly the edge the
 * graph gate forbids. A leaf module of pure types is the lowest edge to split.
 */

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
  /** Bodies were dropped from the client store; refetch before rendering. */
  trimmed?: boolean
}

export type TimelineMessage = {
  id: string
  role: string
  model?: string
  cost?: number
  partIDs: string[]
}
