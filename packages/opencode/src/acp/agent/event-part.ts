import type { ToolPart } from "@nocowboy/sdk/v2"
import { toolCompleted, toolError, toolRunning } from "./event-part-tool"
import { log } from "./log"
import type { AgentState } from "./state"
import { toolStart } from "./tool-calls"
import type { AgentEvent } from "./types"

type PartUpdated = Extract<AgentEvent, { type: "message.part.updated" }>["properties"]

/**
 * A message part changed. Tool parts are the editor's progress bar; text and
 * file parts are not replayed live because the client already has the prompt it
 * submitted (history replay in loadSession does send them).
 */
export async function handlePartUpdated(state: AgentState, props: PartUpdated) {
  log.info("message part updated", { event: props })
  const part = props.part
  const session = state.sessionManager.tryGet(part.sessionID)
  if (!session) return
  if (part.type === "tool") {
    await sendToolPart(state, session.id, part)
    return
  }
  if (part.type !== "text" && part.type !== "file") return
}

/** Dispatch one tool part to the handler that matches its lifecycle state. */
export async function sendToolPart(state: AgentState, sessionId: string, part: ToolPart) {
  await toolStart(state, sessionId, part)
  switch (part.state.status) {
    case "pending":
      state.shellSnapshots.delete(part.callID)
      return
    case "running":
      return toolRunning(state, sessionId, part)
    case "completed":
      return toolCompleted(state, sessionId, part)
    case "error":
      return toolError(state, sessionId, part)
  }
}
