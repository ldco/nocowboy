import { log } from "./log"
import type { AgentState } from "./state"
import type { AgentEvent } from "./types"

type PartDelta = Extract<AgentEvent, { type: "message.part.delta" }>["properties"]

/** Stream a text or reasoning delta as the matching ACP chunk. */
export async function handlePartDelta(state: AgentState, props: PartDelta) {
  const session = state.sessionManager.tryGet(props.sessionID)
  if (!session) return
  const sessionId = session.id

  const message = await state.sdk.session
    .message(
      {
        sessionID: props.sessionID,
        messageID: props.messageID,
        directory: session.cwd,
      },
      { throwOnError: true },
    )
    .then((x) => x.data)
    .catch((error) => {
      log.error("unexpected error when fetching message", { error })
      return undefined
    })

  if (!message || message.info.role !== "assistant") return

  const part = message.parts.find((p) => p.id === props.partID)
  if (!part) return

  if (part.type === "text" && props.field === "text" && part.ignored !== true) {
    await sendChunk(state, sessionId, props, "agent_message_chunk")
    return
  }

  if (part.type === "reasoning" && props.field === "text") {
    await sendChunk(state, sessionId, props, "agent_thought_chunk")
  }
}

async function sendChunk(
  state: AgentState,
  sessionId: string,
  props: PartDelta,
  chunk: "agent_message_chunk" | "agent_thought_chunk",
) {
  await state.connection
    .sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: chunk,
        messageId: props.messageID,
        content: {
          type: "text",
          text: props.delta,
        },
      },
    })
    .catch((error) => {
      log.error("failed to send delta to ACP", { error })
    })
}
