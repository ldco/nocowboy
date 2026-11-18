import { Effect, type Context } from "effect"
import type { SessionID } from "@/session/schema"
import { Activity } from "@/nocowboy/session/activity"
import { ToolBusy } from "@/nocowboy/session/tool-busy"
import { RuntimeFlags } from "@/effect/runtime-flags"
import type { ToolRuntimeDeps } from "./types"
import { subagentStallTimeoutMs, toolHeartbeatIntervalMs, toolHeartbeatMaxMs } from "@/nocowboy/session/watchdog"

export interface HeartbeatDeps {
  flags: Context.Service.Shape<typeof RuntimeFlags.Service>
  activity: Context.Service.Shape<typeof Activity.Service>
  config: ToolRuntimeDeps["config"]
}

/**
 * Keep the session heartbeat fresh while a tool call is in flight. A running
 * tool emits no stream events, so without this a legitimately long tool (a
 * shell command with a large timeout, an MCP call, the merge queue running a
 * feature's verify directives) would be mistaken for a stalled subagent and
 * cancelled. ADR-027: the keep-alive is bounded by the TOOL'S OWN deadline, not
 * the stall window — a tool actively executing is progress. Interactive tools
 * keep the stall window.
 */
export function withToolHeartbeat(deps: HeartbeatDeps, sessionID: SessionID, tool: string) {
  return <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.gen(function* () {
      const config = yield* deps.config.get()
      const stallMs = subagentStallTimeoutMs({ flags: deps.flags, config })
      const intervalMs = toolHeartbeatIntervalMs(stallMs)
      if (intervalMs <= 0) return yield* effect
      return yield* Effect.raceFirst(
        effect,
        Activity.keepAlive(deps.activity, sessionID, {
          intervalMs,
          maxMs: toolHeartbeatMaxMs({ tool, stallMs, sources: config }),
          // Refresh the bounded busy lease: a tool that stops heartbeating must
          // trip the watchdog instead of suppressing it forever.
          onTick: () => ToolBusy.touch(sessionID),
        }),
      )
    })
}
