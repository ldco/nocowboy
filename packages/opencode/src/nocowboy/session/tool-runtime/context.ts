import { DateTime, Effect, type Context } from "effect"
import type { ToolExecutionOptions } from "ai"
import { NoCowboySessionPrompt } from "@/nocowboy/session/prompt"
import { SessionEvent } from "@nocowboy/core/session-event"
import { EventV2Bridge } from "@/event-v2-bridge"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Session } from "@/session/session"
import { Agent } from "@/agent/agent"
import { Permission } from "@/permission"
import type { Tool } from "@/tool/tool"
import type { ToolRuntimeInput } from "./types"
import type { TaskPromptOps } from "@/tool/task"

/** Services the tool context needs to answer metadata updates and permission asks. */
export interface ContextDeps {
  input: ToolRuntimeInput
  promptOps: TaskPromptOps
  sessions: Context.Service.Shape<typeof Session.Service>
  agents: Context.Service.Shape<typeof Agent.Service>
  permission: Context.Service.Shape<typeof Permission.Service>
  events: Context.Service.Shape<typeof EventV2Bridge.Service>
  flags: Context.Service.Shape<typeof RuntimeFlags.Service>
}

/**
 * Build the `Tool.Context` for one call. It carries the abort signal the tool
 * layer was given, so a cancel reaches the tool even inside an uninterruptible
 * region, and it routes metadata/permission through the turn's own processor.
 */
export function makeToolContext(deps: ContextDeps) {
  const { input, promptOps } = deps
  return (args: any, options: ToolExecutionOptions, abort: AbortSignal = options.abortSignal!): Tool.Context => ({
    sessionID: input.session.id,
    abort,
    messageID: input.processor.message.id,
    callID: options.toolCallId,
    extra: { model: input.model, bypassAgentCheck: input.bypassAgentCheck, promptOps },
    agent: input.agent.name,
    messages: input.messages,
    metadata: (val) =>
      Effect.gen(function* () {
        const updated = yield* input.processor.updateToolCall(options.toolCallId, (match) => {
          if (!["running", "pending"].includes(match.state.status)) return match
          // Streaming tools update metadata many times per second. Keep the
          // original start time and title so the UI timer does not restart on
          // every chunk and a later event cannot erase the title.
          const previous = match.state
          const start = previous.status === "running" ? previous.time.start : Date.now()
          return {
            ...match,
            state: {
              ...previous,
              title: val.title ?? (previous.status === "running" ? previous.title : undefined),
              metadata: val.metadata ?? (previous.status === "running" ? previous.metadata : undefined),
              status: "running",
              input: args,
              time: { start },
            },
          }
        })
        // v2 event system: without this the debug session view only saw a tool
        // once at `called` and once at `success`, so a live merge or commit
        // rendered as a frozen gear row for its whole duration.
        if (deps.flags.experimentalEventSystem) {
          yield* deps.events.publish(SessionEvent.Tool.Progress, {
            sessionID: input.session.id,
            callID: options.toolCallId,
            structured: val.metadata ?? {},
            content: [],
            timestamp: DateTime.makeUnsafe(Date.now()),
          })
        }
        return updated
      }),
    ask: (req) =>
      NoCowboySessionPrompt.askPermission({
        permission: deps.permission,
        agents: deps.agents,
        sessions: deps.sessions,
        agent: input.agent,
        session: input.session,
        request: {
          ...req,
          sessionID: input.session.id,
          tool: { messageID: input.processor.message.id, callID: options.toolCallId },
        },
      }).pipe(Effect.orDie),
  })
}
