import { Effect } from "effect"
import { tool, jsonSchema, type ToolExecutionOptions } from "ai"
import { ModelID } from "@/provider/schema"
import { ProviderTransform } from "@/provider/transform"
import { ToolJsonSchema } from "@/tool/json-schema"
import { isToolBlocked } from "@/nocowboy/blocked-tools"
import { ToolBusy } from "@/nocowboy/session/tool-busy"
import { ToolCancellation } from "@/nocowboy/session/tool-cancellation"
import { PartID } from "@/session/schema"
import type { ToolRegistry } from "@/tool/registry"
import type { Tool as AITool } from "ai"
import type { Tool } from "@/tool/tool"
import type { ToolRuntime, ToolSet } from "./types"

type Registered = Effect.Success<ReturnType<ToolRegistry.Interface["tools"]>>[number]

/** Register every built-in tool the agent may use, each under its own deadline. */
export function registerBuiltinTools(
  runtime: ToolRuntime,
  registry: ToolRegistry.Interface,
  tools: ToolSet,
): Effect.Effect<void, never, never> {
  return Effect.gen(function* () {
    const { model, agent } = runtime.input
    for (const item of yield* registry.tools({
      modelID: ModelID.make(model.api.id),
      providerID: model.providerID,
      agent,
    })) {
      // PreToolUse block check: registered blockers can prevent tools from
      // being available to the model. Currently blocks nutausik_task_done.
      const blockResult: any = yield* Effect.promise(() => isToolBlocked(item.id))
      if (blockResult.blocked) continue
      const schema = ProviderTransform.schema(model, ToolJsonSchema.fromTool(item))
      tools[item.id] = tool({
        description: item.description,
        inputSchema: jsonSchema(schema),
        execute(args: any, options: ToolExecutionOptions) {
          return builtinExecute(runtime, item, args, options)
        },
      })
    }
  })
}

function builtinExecute(runtime: ToolRuntime, item: Registered, args: any, options: ToolExecutionOptions) {
  const { session, processor } = runtime.input
  // nocowboy_change - mark the session busy for the tool's lifetime so the idle
  // watchdog does not abort a turn that is legitimately waiting
  // (question/permission). The lease is bounded and refreshed by the heartbeat,
  // so a hung tool cannot shield itself.
  ToolBusy.enter(session.id)
  // Register a cancellation signal for this call: a session abort must reach
  // the tool even while the turn fiber cannot be interrupted.
  const cancellation = ToolCancellation.register(session.id)
  return runtime.run.promise(
    runtime
      .runWithDeadline(
        item.id,
        args,
        options,
        (ctx) =>
          Effect.gen(function* () {
            yield* runtime.plugin.trigger(
              "tool.execute.before",
              { tool: item.id, sessionID: ctx.sessionID, callID: ctx.callID },
              { args },
            )
            const result = yield* item.execute(args, ctx)
            const output = {
              ...result,
              attachments: result.attachments?.map((attachment) => ({
                ...attachment,
                id: PartID.ascending(),
                sessionID: ctx.sessionID,
                messageID: processor.message.id,
              })),
            }
            yield* runtime.plugin.trigger(
              "tool.execute.after",
              { tool: item.id, sessionID: ctx.sessionID, callID: ctx.callID, args },
              output,
            )
            // A session-level cancel (ESC / orphan sweep) aborts the tool
            // through `cancellation`, which may win the race against the AI SDK
            // signal. Both are authoritative: a cancelled tool must still
            // persist its final output (truncated bash output) instead of
            // becoming an error.
            if (options.abortSignal?.aborted || cancellation.signal.aborted) {
              yield* processor.completeToolCall(options.toolCallId, output)
            }
            return output
          }),
        cancellation.signal,
      )
      .pipe(
        runtime.withToolHeartbeat(session.id, item.id),
        Effect.ensuring(
          Effect.sync(() => {
            cancellation.release()
            ToolBusy.leave(session.id)
          }),
        ), // nocowboy_change
      ),
  )
}
