/**
 * Process control for MCP servers from the TUI.
 *
 * `connect`/`disconnect` only attach a client to an already-listening server;
 * community servers are declared with `enabled: false`, so there is no process
 * to connect to until the server side starts one. These helpers keep the
 * start/stop dispatch in one place so the dialog, the local context and the
 * tests agree on which call an action performs.
 */
export type McpControlAction = "start" | "stop"

export interface McpControlClient {
  mcp: {
    start: (input: { name: string }) => Promise<unknown>
    stop: (input: { name: string }) => Promise<unknown>
  }
}

/** A connected server is stopped; anything else (disabled, failed) is started. */
export function mcpActionForStatus(status: string | undefined): McpControlAction {
  return status === "connected" ? "stop" : "start"
}

export function controlMcp(client: McpControlClient, name: string, action: McpControlAction): Promise<unknown> {
  return action === "stop" ? client.mcp.stop({ name }) : client.mcp.start({ name })
}
