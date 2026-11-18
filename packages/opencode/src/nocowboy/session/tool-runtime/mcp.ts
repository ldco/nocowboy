import { Effect } from "effect"
import { asSchema, jsonSchema, type ToolExecutionOptions } from "ai"
import { ProviderTransform } from "@/provider/transform"
import { ToolBusy } from "@/nocowboy/session/tool-busy"
import { ToolCancellation } from "@/nocowboy/session/tool-cancellation"
import { PartID } from "@/session/schema"
import type { MCP } from "@/mcp"
import type { MessageV2 } from "@/session/message-v2"
import type { Tool } from "@/tool/tool"
import type { ToolRuntime, ToolSet } from "./types"

type McpTool = Effect.Success<ReturnType<MCP.Interface["tools"]>>[string]

/** Register every MCP server tool, wrapped in the same deadline/busy path. */
export function registerMcpTools(
  runtime: ToolRuntime,
  mcp: MCP.Interface,
  tools: ToolSet,
): Effect.Effect<void, never, never> {
  return Effect.gen(function* () {
    for (const [key, item] of Object.entries(yield* mcp.tools())) {
      const execute = item.execute
      if (!execute) continue
      const schema = yield* Effect.promise(() => Promise.resolve(asSchema(item.inputSchema).jsonSchema))
      const transformed = ProviderTransform.schema(runtime.input.model, schema)
      item.inputSchema = jsonSchema(transformed)
      item.execute = (args, opts) => mcpExecute(runtime, key, execute, args, opts)
      tools[key] = item
    }
  })
}

function mcpExecute(
  runtime: ToolRuntime,
  key: string,
  execute: NonNullable<McpTool["execute"]>,
  args: any,
  opts: ToolExecutionOptions,
) {
  const { session } = runtime.input
  // nocowboy_change - same busy marking as the built-in tools above
  ToolBusy.enter(session.id)
  const cancellation = ToolCancellation.register(session.id)
  return runtime.run.promise(
    runtime
      .runWithDeadline(key, args, opts, (ctx) => mcpBody(runtime, key, execute, args, opts, ctx), cancellation.signal)
      .pipe(
        runtime.withToolHeartbeat(session.id, key),
        Effect.ensuring(
          Effect.sync(() => {
            cancellation.release()
            ToolBusy.leave(session.id)
          }),
        ), // nocowboy_change
      ),
  )
}

function mcpBody(
  runtime: ToolRuntime,
  key: string,
  execute: NonNullable<McpTool["execute"]>,
  args: any,
  opts: ToolExecutionOptions,
  ctx: Tool.Context,
) {
  const { processor, agent } = runtime.input
  return Effect.gen(function* () {
    yield* runtime.plugin.trigger(
      "tool.execute.before",
      { tool: key, sessionID: ctx.sessionID, callID: opts.toolCallId },
      { args },
    )
    const result: Awaited<ReturnType<NonNullable<McpTool["execute"]>>> = yield* Effect.gen(function* () {
      yield* ctx.ask({ permission: key, metadata: {}, patterns: ["*"], always: ["*"] })
      // An MCP call is a network round-trip to an external process.
      // `Effect.promise` made it uninterruptible, so ESC could not stop a hung
      // server; `Effect.tryPromise` lets the tool fiber die and the abort signal
      // cancels the SDK request.
      return yield* Effect.tryPromise(() => execute(args, { ...opts, abortSignal: ctx.abort }))
    }).pipe(
      Effect.withSpan("Tool.execute", {
        attributes: {
          "tool.name": key,
          "tool.call_id": opts.toolCallId,
          "session.id": ctx.sessionID,
          "message.id": processor.message.id,
        },
      }),
    )
    yield* runtime.plugin.trigger(
      "tool.execute.after",
      { tool: key, sessionID: ctx.sessionID, callID: opts.toolCallId, args },
      result,
    )
    const output = yield* runtime.truncate.output(mcpText(result.content), {}, agent).pipe(
      Effect.map((truncated) => ({
        title: "",
        metadata: {
          ...result.metadata,
          truncated: truncated.truncated,
          ...(truncated.truncated && { outputPath: truncated.outputPath }),
        },
        output: truncated.content,
        attachments: mcpAttachments(result.content).map((attachment) => ({
          ...attachment,
          id: PartID.ascending(),
          sessionID: ctx.sessionID,
          messageID: processor.message.id,
        })),
        content: result.content,
      })),
    )
    if (opts.abortSignal?.aborted) {
      yield* processor.completeToolCall(opts.toolCallId, output)
    }
    return output
  })
}

/** Text and embedded-resource bodies of an MCP result, in one string. */
export function mcpText(content: McpContent[]): string {
  return content
    .flatMap((item) => {
      if (item.type === "text") return [item.text]
      if (item.type === "resource" && item.resource.text) return [item.resource.text]
      return []
    })
    .join("\n\n")
}

type McpContent = Awaited<ReturnType<NonNullable<McpTool["execute"]>>>["content"][number]

/** Images and resource blobs become file parts the UI can render. */
export function mcpAttachments(
  content: McpContent[],
): Omit<MessageV2.FilePart, "id" | "sessionID" | "messageID">[] {
  const attachments: Omit<MessageV2.FilePart, "id" | "sessionID" | "messageID">[] = []
  for (const contentItem of content) {
    if (contentItem.type === "image") {
      attachments.push({
        type: "file",
        mime: contentItem.mimeType,
        url: `data:${contentItem.mimeType};base64,${contentItem.data}`,
      })
    } else if (contentItem.type === "resource") {
      const { resource } = contentItem
      if (resource.blob) {
        attachments.push({
          type: "file",
          mime: resource.mimeType ?? "application/octet-stream",
          url: `data:${resource.mimeType ?? "application/octet-stream"};base64,${resource.blob}`,
          filename: resource.uri,
        })
      }
    }
  }
  return attachments
}
