import { type PlanEntry, type ToolCallContent } from "@agentclientprotocol/sdk"
import { Hash } from "@nocowboy/core/util/hash"
import { ShellID } from "@/tool/shell/id"
import { Result } from "effect"
import type { ToolPart } from "@nocowboy/sdk/v2"
import { log } from "./log"
import type { AgentState } from "./state"
import { decodeTodos } from "./todos"
import { shellOutput } from "./tool-calls"
import { completedToolContent, completedToolRawOutput, toLocations, toToolKind } from "./tools"

/** A running tool: shell output is coalesced, every other tool reports progress. */
export async function toolRunning(state: AgentState, sessionId: string, part: ToolPart) {
  const output = shellOutput(part)
  const content: ToolCallContent[] = []
  if (output) {
    const hash = Hash.fast(output)
    if (part.tool === ShellID.ToolID) {
      if (state.shellSnapshots.get(part.callID) === hash) {
        await state.connection
          .sessionUpdate({
            sessionId,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: part.callID,
              status: "in_progress",
              kind: toToolKind(part.tool),
              title: part.tool,
              locations: toLocations(part.tool, part.state.input),
              rawInput: part.state.input,
            },
          })
          .catch((error) => {
            log.error("failed to send tool in_progress to ACP", { error })
          })
        return
      }
      state.shellSnapshots.set(part.callID, hash)
    }
    content.push({
      type: "content",
      content: {
        type: "text",
        text: output,
      },
    })
  }
  await state.connection
    .sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: part.callID,
        status: "in_progress",
        kind: toToolKind(part.tool),
        title: part.tool,
        locations: toLocations(part.tool, part.state.input),
        rawInput: part.state.input,
        ...(content.length > 0 && { content }),
      },
    })
    .catch((error) => {
      log.error("failed to send tool in_progress to ACP", { error })
    })
}

/** A finished tool: content, diff, attachments, and the todo plan it may carry. */
export async function toolCompleted(state: AgentState, sessionId: string, part: ToolPart) {
  state.toolStarts.delete(part.callID)
  state.shellSnapshots.delete(part.callID)
  const kind = toToolKind(part.tool)
  const content = completedToolContent(part, kind)

  if (part.tool === "todowrite") {
    await sendTodoPlan(state, sessionId, part)
  }

  await state.connection
    .sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: part.callID,
        status: "completed",
        kind,
        content,
        title: part.state.status === "completed" ? part.state.title : part.tool,
        rawInput: part.state.status === "completed" ? part.state.input : {},
        rawOutput: completedToolRawOutput(part),
      },
    })
    .catch((error) => {
      log.error("failed to send tool completed to ACP", { error })
    })
}

/** `todowrite` carries the agent's plan: publish it as an ACP plan update. */
async function sendTodoPlan(state: AgentState, sessionId: string, part: ToolPart) {
  if (part.state.status !== "completed") return
  const parsedTodos = decodeTodos(part.state.output)
  if (Result.isFailure(parsedTodos)) {
    log.error("failed to parse todo output", { error: parsedTodos.failure })
    return
  }
  await state.connection
    .sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: "plan",
        entries: parsedTodos.success.map((todo) => ({
          priority: "medium",
          status: todo.status as PlanEntry["status"],
          content: todo.content,
        })),
      },
    })
    .catch((error) => {
      log.error("failed to send session update for todo", { error })
    })
}

/** A failed tool: the error text is the only useful output. */
export async function toolError(state: AgentState, sessionId: string, part: ToolPart) {
  state.toolStarts.delete(part.callID)
  state.shellSnapshots.delete(part.callID)
  await state.connection
    .sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: part.callID,
        status: "failed",
        kind: toToolKind(part.tool),
        title: part.tool,
        rawInput: "input" in part.state ? part.state.input : {},
        content: [
          {
            type: "content",
            content: {
              type: "text",
              text: part.state.status === "error" ? part.state.error : "",
            },
          },
        ],
        rawOutput: {
          error: part.state.status === "error" ? part.state.error : "",
          metadata: "metadata" in part.state ? part.state.metadata : {},
        },
      },
    })
    .catch((error) => {
      log.error("failed to send tool error to ACP", { error })
    })
}
