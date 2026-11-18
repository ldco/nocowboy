import { Effect } from "effect"
import { makeToolContext } from "./tool-runtime/context"
import { runWithDeadline } from "./tool-runtime/deadline"
import { withToolHeartbeat } from "./tool-runtime/heartbeat"
import { registerBuiltinTools } from "./tool-runtime/builtin"
import { registerMcpTools } from "./tool-runtime/mcp"
import type { ToolRuntime, ToolRuntimeDeps, ToolRuntimeInput, ToolSet } from "./tool-runtime/types"

export type { ToolRuntime, ToolRuntimeDeps, ToolRuntimeInput, ToolSet } from "./tool-runtime/types"

/**
 * Resolve the tool layer for one step: built-in and MCP tools, each behind the
 * same wall-clock deadline, busy lease and heartbeat.
 */
export const resolveTools = Effect.fn("SessionPrompt.resolveTools")(function* (
  input: ToolRuntimeInput,
  deps: ToolRuntimeDeps,
) {
  const runtime = yield* makeToolRuntime(input, deps)
  const tools: ToolSet = {}
  yield* registerBuiltinTools(runtime, deps.registry, tools)
  yield* registerMcpTools(runtime, deps.mcp, tools)
  return tools
})

/** Bind the turn's services and callbacks into one reusable runtime object. */
const makeToolRuntime = Effect.fn("SessionPrompt.toolRuntime")(function* (input: ToolRuntimeInput, deps: ToolRuntimeDeps) {
  const promptOps = yield* deps.ops
  const run = yield* deps.runner
  const context = makeToolContext({
    input,
    promptOps,
    sessions: deps.sessions,
    agents: deps.agents,
    permission: deps.permission,
    events: deps.events,
    flags: deps.flags,
  })
  const runtime: ToolRuntime = {
    input,
    ops: promptOps,
    run,
    config: deps.config,
    plugin: deps.plugin,
    truncate: deps.truncate,
    context,
    runWithDeadline: (tool, args, options, body, cancellation) =>
      runWithDeadline({ input, config: deps.config, context, tool, args, options, body, cancellation }),
    withToolHeartbeat: (sessionID, tool) =>
      withToolHeartbeat({ flags: deps.flags, activity: deps.activity, config: deps.config }, sessionID, tool),
  }
  return runtime
})
