// The NUTAUSIK daemon must say WHICH harness build is answering, in-band.
//
// The static package version (`NUTAUSIK_VERSION`) never changes across harness
// releases, so it cannot expose a daemon that survived an upgrade. The hidden
// `__nutausik` entrypoint passes `BuildIdentity.id()` into `startMcpServer`, and
// the id comes back in MCP `initialize.result.serverInfo.version`. A client that
// sees an unexpected build id knows it is talking to a stale process.

import { describe, expect, test } from "bun:test"
import { spawn, type ChildProcess } from "node:child_process"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"

const pkgRoot = path.resolve(import.meta.dir, "../..")

const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "inband-probe", version: "1" },
  },
})

function firstLine(proc: ChildProcess, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = ""
    let stderr = ""
    const timer = setTimeout(() => reject(new Error(`no initialize answer in ${timeoutMs}ms: ${stderr}`)), timeoutMs)
    proc.stderr?.on("data", (chunk) => (stderr += String(chunk)))
    proc.stdout?.on("data", (chunk) => {
      buffer += String(chunk)
      const newline = buffer.indexOf("\n")
      if (newline < 0) return
      clearTimeout(timer)
      resolve(buffer.slice(0, newline))
    })
    proc.once("exit", (code) => {
      clearTimeout(timer)
      reject(new Error(`daemon exited before answering (code ${code}): ${stderr}`))
    })
  })
}

describe("__nutausik daemon identity", () => {
  test("reports the harness build id in serverInfo.version", async () => {
    await using tmp = await tmpdir()
    const proc = spawn(process.execPath, ["--conditions=browser", path.join(pkgRoot, "src/index.ts"), "__nutausik"], {
      cwd: tmp.path,
      env: { ...process.env, NOCOWBOY_BUILD_ID: "inband-build-probe" },
      stdio: ["pipe", "pipe", "pipe"],
    })
    try {
      proc.stdin?.write(INITIALIZE + "\n")
      const body = JSON.parse(await firstLine(proc, 30_000)) as {
        result: { serverInfo: { name: string; version: string } }
      }
      expect(body.result.serverInfo).toEqual({ name: "nutausik", version: "inband-build-probe" })
    } finally {
      proc.kill("SIGKILL")
    }
  }, 60_000)
})
