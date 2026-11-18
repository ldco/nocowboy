import { ShellID } from "@/tool/shell/id"
import type { ToolPart } from "@nocowboy/sdk/v2"
import { log } from "./log"
import type { AgentState } from "./state"
import { toToolKind } from "./tools"

/** The live shell output a running tool part carries, if it is a shell part. */
export function shellOutput(part: ToolPart) {
  if (part.tool !== ShellID.ToolID) return
  if (!("metadata" in part.state) || !part.state.metadata || typeof part.state.metadata !== "object") return
  const output = part.state.metadata["output"]
  if (typeof output !== "string") return
  return output
}

/** Announce a tool call once, when its first part update arrives. */
export async function toolStart(state: AgentState, sessionId: string, part: ToolPart) {
  if (state.toolStarts.has(part.callID)) return
  state.toolStarts.add(part.callID)
  await state.connection
    .sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: "tool_call",
        toolCallId: part.callID,
        title: part.tool,
        kind: toToolKind(part.tool),
        status: "pending",
        locations: [],
        rawInput: {},
      },
    })
    .catch((error) => {
      log.error("failed to send tool pending to ACP", { error })
    })
}
