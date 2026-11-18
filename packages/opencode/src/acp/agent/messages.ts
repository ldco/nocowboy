import { ModelID, ProviderID } from "@/provider/schema"
import type { SessionMessageResponse } from "@nocowboy/sdk/v2"
import { sendToolPart } from "./event-part"
import { sendFilePart, sendReasoningPart, sendTextPart } from "./message-content"
import { log } from "./log"
import type { AgentState } from "./state"

/**
 * Replay a stored message into the editor. Live parts arrive through the event
 * stream; this path serves loadSession, forkSession and resumeSession, where
 * the client has no history yet.
 */
export async function processMessage(state: AgentState, message: SessionMessageResponse) {
  log.debug("process message", message)
  if (message.info.role !== "assistant" && message.info.role !== "user") return
  const sessionId = message.info.sessionID

  for (const part of message.parts) {
    if (part.type === "tool") {
      await sendToolPart(state, sessionId, part)
    } else if (part.type === "text") {
      await sendTextPart(state, message, part)
    } else if (part.type === "file") {
      await sendFilePart(state, message, part)
    } else if (part.type === "reasoning") {
      await sendReasoningPart(state, message, part)
    }
  }
}

export async function loadSessionMessages(
  state: AgentState,
  directory: string,
  sessionId: string,
  limit?: number,
) {
  return state.sdk.session
    .messages(
      {
        sessionID: sessionId,
        directory,
        limit,
      },
      { throwOnError: true },
    )
    .then((x) => x.data)
    .catch((error) => {
      log.error("unexpected error when fetching message", { error })
      return undefined
    })
}

/** Restore the model, variant and mode the last user message selected. */
export function restoreSessionStateFromMessages(
  state: AgentState,
  sessionId: string,
  messages: SessionMessageResponse[] | undefined,
) {
  const lastUser = messages?.findLast((message) => message.info.role === "user")?.info
  if (lastUser?.role !== "user") return

  state.sessionManager.setModel(sessionId, {
    providerID: ProviderID.make(lastUser.model.providerID),
    modelID: ModelID.make(lastUser.model.modelID),
  })
  state.sessionManager.setVariant(sessionId, lastUser.model.variant)
  if (lastUser.agent) {
    state.sessionManager.setMode(sessionId, lastUser.agent)
  }
}
