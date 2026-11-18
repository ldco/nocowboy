import type { Effect } from "effect"
import type { Tool as AITool, ToolExecutionOptions } from "ai"
import type { Agent } from "@/agent/agent"
import type { Provider } from "@/provider/provider"
import type * as Session from "@/session/session"
import type { MessageV2 } from "@/session/message-v2"
import type * as SessionProcessor from "@/session/processor"
import type { Tool } from "@/tool/tool"
import type { EffectBridge } from "@/effect/bridge"
import type { TaskPromptOps } from "@/tool/task"
import type { ToolDeadlineError } from "@/nocowboy/session/tool-deadline"
import { Config as ConfigService } from "@/config/config"
import { Session as SessionService } from "@/session/session"
import { Agent as AgentService } from "@/agent/agent"
import { Permission as PermissionService } from "@/permission"
import { EventV2Bridge as EventBridge } from "@/event-v2-bridge"
import { RuntimeFlags as FlagsService } from "@/effect/runtime-flags"
import { Activity as ActivityService } from "@/nocowboy/session/activity"
import { Plugin as PluginService } from "@/plugin"
import { Truncate as TruncateService } from "@/tool/truncate"
import { ToolRegistry as RegistryService } from "@/tool/registry"
import { MCP as McpService } from "@/mcp"
import type { Plugin } from "@/plugin"
import type { Truncate } from "@/tool/truncate"
import type { Context } from "effect"

/** Everything the turn hands to the tool layer; nothing is read from the turn itself. */
export interface ToolRuntimeInput {
  agent: Agent.Info
  model: Provider.Model
  session: Session.Info
  tools?: Record<string, boolean>
  processor: Pick<SessionProcessor.Handle, "message" | "updateToolCall" | "completeToolCall">
  bypassAgentCheck: boolean
  messages: MessageV2.WithParts[]
}

/** Turn-level callbacks the tool layer cannot construct on its own. */
/**
 * Services the turn already holds. They arrive as values, never as `yield*`
 * requirements: resolving tools must not widen the caller's effect context.
 */
export interface ToolRuntimeDeps {
  ops: Effect.Effect<TaskPromptOps>
  config: Context.Service.Shape<typeof ConfigService.Service>
  sessions: Context.Service.Shape<typeof SessionService.Service>
  agents: Context.Service.Shape<typeof AgentService.Service>
  permission: Context.Service.Shape<typeof PermissionService.Service>
  events: Context.Service.Shape<typeof EventBridge.Service>
  flags: Context.Service.Shape<typeof FlagsService.Service>
  activity: Context.Service.Shape<typeof ActivityService.Service>
  plugin: Context.Service.Shape<typeof PluginService.Service>
  truncate: Context.Service.Shape<typeof TruncateService.Service>
  registry: Context.Service.Shape<typeof RegistryService.Service>
  mcp: Context.Service.Shape<typeof McpService.Service>
  runner: Effect.Effect<EffectBridge.Shape>
}

export interface ToolCall {
  args: any
  options: ToolExecutionOptions
}

/**
 * One resolved tool layer for one step: the context factory, the deadline
 * wrapper and the heartbeat are built once against the step's input, so a tool
 * implementation receives them instead of rebuilding the plumbing.
 */
export interface ToolRuntime {
  input: ToolRuntimeInput
  ops: TaskPromptOps
  run: EffectBridge.Shape
  config: ToolRuntimeDeps["config"]
  plugin: Context.Service.Shape<typeof Plugin.Service>
  truncate: Context.Service.Shape<typeof Truncate.Service>
  context(args: any, options: ToolExecutionOptions, abort?: AbortSignal): Tool.Context
  runWithDeadline<A, E, R>(
    tool: string,
    args: any,
    options: ToolExecutionOptions,
    body: (ctx: Tool.Context) => Effect.Effect<A, E, R>,
    cancellation?: AbortSignal,
  ): Effect.Effect<A, E | ToolDeadlineError, R>
  withToolHeartbeat(
    sessionID: Session.Info["id"],
    tool: string,
  ): <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
}

export type ToolSet = Record<string, AITool>
