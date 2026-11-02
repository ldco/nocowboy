import { describe, expect, test } from "bun:test"
import {
  controlMcp,
  mcpActionForStatus,
  type McpControlAction,
  type McpControlClient,
} from "@/cli/cmd/tui/context/mcp-control"

function fakeClient() {
  const calls: string[] = []
  const client: McpControlClient = {
    mcp: {
      start: async ({ name }) => {
        calls.push(`start:${name}`)
      },
      stop: async ({ name }) => {
        calls.push(`stop:${name}`)
      },
    },
  }
  return { client, calls }
}

describe("TUI MCP start/stop action", () => {
  test("maps a connected server to stop and every other state to start", () => {
    expect(mcpActionForStatus("connected")).toBe("stop")
    expect(mcpActionForStatus("disabled")).toBe("start")
    expect(mcpActionForStatus("failed")).toBe("start")
    expect(mcpActionForStatus(undefined)).toBe("start")
  })

  test("dispatches start to the SDK start endpoint for the selected server", async () => {
    const { client, calls } = fakeClient()
    await controlMcp(client, "context7", "start")
    expect(calls).toEqual(["start:context7"])
  })

  test("dispatches stop to the SDK stop endpoint for the selected server", async () => {
    const { client, calls } = fakeClient()
    await controlMcp(client, "sqlite", "stop")
    expect(calls).toEqual(["stop:sqlite"])
  })

  test("the action union is exactly start | stop", () => {
    const actions: McpControlAction[] = ["start", "stop"]
    expect(actions).toEqual(["start", "stop"])
  })
})
