import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { resolveMcpUrl } from "@/tool/complete_task"

async function homeWithPorts(ports: Record<string, unknown>): Promise<string> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "complete-task-url-"))
  await fs.mkdir(path.join(home, ".nocowboy", "mcp"), { recursive: true })
  await fs.writeFile(path.join(home, ".nocowboy", "mcp", "ports.json"), JSON.stringify(ports))
  return home
}

describe("resolveMcpUrl", () => {
  test("uses the port lifecycle actually bound, not a hardcoded one", async () => {
    const home = await homeWithPorts({ constitution: 9203 })
    expect(resolveMcpUrl("constitution", undefined, home)).toBe("http://127.0.0.1:9203/mcp")
  })

  test("an explicit env override wins over the port map", async () => {
    const home = await homeWithPorts({ constitution: 9203 })
    expect(resolveMcpUrl("constitution", "http://127.0.0.1:9999/mcp", home)).toBe("http://127.0.0.1:9999/mcp")
  })

  test("a missing port map yields null so the check is skipped", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "complete-task-url-"))
    expect(resolveMcpUrl("constitution", undefined, home)).toBeNull()
  })

  test("a server absent from the map yields null", async () => {
    const home = await homeWithPorts({ hooks: 9212 })
    expect(resolveMcpUrl("constitution", undefined, home)).toBeNull()
  })
})
