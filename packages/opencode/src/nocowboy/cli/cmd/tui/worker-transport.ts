/**
 * Transport adapters between the TUI thread and the server worker.
 *
 * The TUI issues ordinary fetch/EventSource calls; both are forwarded over the
 * worker RPC so the server realm owns the database and the network. The adapters
 * live here so thread.ts stays the process wiring, not the transport.
 */
import { mark as fdMark } from "@/nocowboy/diagnostics/fd-probe"
import type { GlobalEvent } from "@nocowboy/sdk/v2"
import type { EventSource } from "@tui/context/sdk"
import type { RpcClient } from "./worker-client"

export function createWorkerFetch(client: RpcClient): typeof fetch {
  const fn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    fdMark("main:fetch:enter")
    const request = new Request(input, init)
    const body = request.body ? await request.text() : undefined
    const result = await client.call("fetch", {
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body,
    })
    const response = new Response(result.body, {
      status: result.status,
      headers: result.headers,
    })
    fdMark("main:fetch:exit")
    return response
  }
  return fn as typeof fetch
}

export function createEventSource(client: RpcClient): EventSource {
  return {
    subscribe: async (handler) => {
      return client.on<GlobalEvent>("global.event", (e) => {
        fdMark("main:event:enter")
        handler(e)
        fdMark("main:event:exit")
      })
    },
  }
}
