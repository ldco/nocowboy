import { MCP } from "@/mcp"
import { Config } from "@/config/config"
import { Launcher } from "@/nocowboy/mcp/launcher"
import { McpLifecycle, waitForPort } from "@/nocowboy/mcp/lifecycle"
import { mcpServerPort } from "@/nocowboy/mcp/ports"
import { Effect, Schema } from "effect"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { AddPayload, AuthCallbackPayload, StatusMap, UnsupportedOAuthError } from "../groups/mcp"

/** Lifecycle-managed servers are loopback proxies; external URLs connect directly. */
function isLocalProxy(url: string): boolean {
  try {
    const host = new URL(url).hostname
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1"
  } catch {
    return false
  }
}

export const mcpHandlers = HttpApiBuilder.group(InstanceHttpApi, "mcp", (handlers) =>
  Effect.gen(function* () {
    const mcp = yield* MCP.Service

    const status = Effect.fn("McpHttpApi.status")(function* () {
      return yield* mcp.status()
    })

    const add = Effect.fn("McpHttpApi.add")(function* (ctx: { payload: typeof AddPayload.Type }) {
      const result = (yield* mcp.add(ctx.payload.name, ctx.payload.config)).status
      return yield* Schema.decodeUnknownEffect(StatusMap)(
        "status" in result ? { [ctx.payload.name]: result } : result,
      ).pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
    })

    const authStart = Effect.fn("McpHttpApi.authStart")(function* (ctx: { params: { name: string } }) {
      if (!(yield* mcp.supportsOAuth(ctx.params.name))) {
        return yield* new UnsupportedOAuthError({ error: `MCP server ${ctx.params.name} does not support OAuth` })
      }
      return yield* mcp.startAuth(ctx.params.name)
    })

    const authCallback = Effect.fn("McpHttpApi.authCallback")(function* (ctx: {
      params: { name: string }
      payload: typeof AuthCallbackPayload.Type
    }) {
      return yield* mcp.finishAuth(ctx.params.name, ctx.payload.code)
    })

    const authAuthenticate = Effect.fn("McpHttpApi.authAuthenticate")(function* (ctx: { params: { name: string } }) {
      if (!(yield* mcp.supportsOAuth(ctx.params.name))) {
        return yield* new UnsupportedOAuthError({ error: `MCP server ${ctx.params.name} does not support OAuth` })
      }
      return yield* mcp.authenticate(ctx.params.name)
    })

    const authRemove = Effect.fn("McpHttpApi.authRemove")(function* (ctx: { params: { name: string } }) {
      yield* mcp.removeAuth(ctx.params.name)
      return { success: true as const }
    })

    const connect = Effect.fn("McpHttpApi.connect")(function* (ctx: { params: { name: string } }) {
      yield* mcp.connect(ctx.params.name)
      return true
    })

    const disconnect = Effect.fn("McpHttpApi.disconnect")(function* (ctx: { params: { name: string } }) {
      yield* mcp.disconnect(ctx.params.name)
      return true
    })

    /**
     * On-demand process control for TUI start/stop. `connect`/`disconnect`
     * only attach a client to an already-listening URL; community servers are
     * declared with `enabled: false` and have no process until this runs.
     */
    const start = Effect.fn("McpHttpApi.start")(function* (ctx: { params: { name: string } }) {
      const cfg = yield* Config.Service
      const config = yield* cfg.get()
      const entry = config.mcp?.[ctx.params.name]
      if (!entry || typeof entry !== "object" || !("type" in entry)) return false

      if (entry.type === "remote" && isLocalProxy(entry.url)) {
        const cmd = yield* Effect.promise(() => Launcher.command(ctx.params.name))
        if (!cmd) return false
        const port = mcpServerPort(ctx.params.name, entry, Object.keys(config.mcp ?? {}))
        const ok = yield* Effect.tryPromise(() => McpLifecycle.startOne(ctx.params.name, cmd, port)).pipe(
          Effect.catch(() => Effect.succeed(undefined)),
        )
        if (!ok || !(yield* Effect.promise(() => waitForPort(port)))) return false
      }

      yield* mcp.connect(ctx.params.name)
      return true
    })

    const stop = Effect.fn("McpHttpApi.stop")(function* (ctx: { params: { name: string } }) {
      const cfg = yield* Config.Service
      const config = yield* cfg.get()
      const entry = config.mcp?.[ctx.params.name]
      yield* mcp.disconnect(ctx.params.name)
      if (entry && typeof entry === "object" && "type" in entry && entry.type === "remote" && isLocalProxy(entry.url)) {
        yield* Effect.promise(() => McpLifecycle.stopOne(ctx.params.name))
      }
      return true
    })

    return handlers
      .handle("status", status)
      .handle("add", add)
      .handle("authStart", authStart)
      .handle("authCallback", authCallback)
      .handle("authAuthenticate", authAuthenticate)
      .handle("authRemove", authRemove)
      .handle("connect", connect)
      .handle("disconnect", disconnect)
      .handle("start", start)
      .handle("stop", stop)
  }),
)
