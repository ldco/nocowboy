import type { Event, SyncEventMessagePartUpdated } from "@nocowboy/sdk/v2"

export type ModeOption = { id: string; name: string; description?: string }
export type ModelOption = { modelId: string; name: string }

export type MessagePartUpdated = {
  id: string
  type: "message.part.updated"
  properties: SyncEventMessagePartUpdated["data"]
}

export type AgentEvent = Event | MessagePartUpdated
