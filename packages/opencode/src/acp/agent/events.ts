import type { GlobalEvent } from "@nocowboy/sdk/v2"
import { handlePartDelta } from "./event-delta"
import { handlePartUpdated } from "./event-part"
import { handlePermissionAsked } from "./event-permission"
import type { AgentState } from "./state"
import type { AgentEvent } from "./types"

/**
 * The global event stream is the agent's only source of live state. One
 * dispatcher normalizes the sync envelope and hands each event to the module
 * that owns it, so a new event type is one case and one file.
 */
export async function handleEvent(state: AgentState, payload: GlobalEvent["payload"]) {
  const event = normalize(payload)
  if (!event) return

  switch (event.type) {
    case "permission.asked":
      return handlePermissionAsked(state, event.properties)
    case "message.part.updated":
      return handlePartUpdated(state, event.properties)
    case "message.part.delta":
      return handlePartDelta(state, event.properties)
  }
}

/** Only one sync name carries a live part update; everything else passes through. */
function normalize(payload: GlobalEvent["payload"]): AgentEvent | undefined {
  if (payload.type !== "sync") return payload
  if (payload.name !== "message.part.updated.1") return undefined
  return { id: payload.id, type: "message.part.updated", properties: payload.data }
}
