import { afterEach, describe, expect, test } from "bun:test"
import { spawn, type ChildProcess } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, connect, type AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"

const PROXY = path.join(import.meta.dir, "..", "..", "src", "nocowboy", "mcp", "proxy-standalone.mjs")
const children: ChildProcess[] = []
const dirs: string[] = []

afterEach(() => {
  for (const child of children.splice(0)) {
    try { child.kill("SIGKILL") } catch {}
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port
      server.close(() => resolve(port))
    })
  })
}

function waitExit(child: ChildProcess, ms: number): Promise<number | null> {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode)
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms)
    child.once("exit", (code) => {
      clearTimeout(timer)
      resolve(code)
    })
  })
}

async function waitFor(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (check()) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return false
}

function fixture(): { dir: string; childPath: string; pidFile: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nc-mcp-idle-"))
  dirs.push(dir)
  const childPath = path.join(dir, "child.mjs")
  const pidFile = path.join(dir, "child.pid")
  writeFileSync(
    childPath,
    'import { writeFileSync } from "node:fs"\nwriteFileSync(process.argv[2], String(process.pid))\nprocess.stdin.resume()\n',
  )
  return { dir, childPath, pidFile }
}

async function startProxy(input: { idleMs: number; childPath: string; pidFile: string }) {
  const port = await freePort()
  const child = spawn("node", [PROXY, String(port), `node ${input.childPath} ${input.pidFile}`], {
    env: { ...process.env, NOCOWBOY_MCP_IDLE_MS: String(input.idleMs) },
    stdio: ["ignore", "pipe", "pipe"],
  })
  children.push(child)
  let stderr = ""
  const listening = new Promise<void>((resolve) => {
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString()
      if (stderr.includes("listening on port")) resolve()
    })
  })
  return { child, port, listening }
}

describe("MCP proxy lifecycle", () => {
  test("reclaims an idle proxy and kills its backend", async () => {
    const fx = fixture()
    const { child, listening } = await startProxy({ idleMs: 500, childPath: fx.childPath, pidFile: fx.pidFile })
    await listening
    expect(await waitFor(() => {
      try { return readFileSync(fx.pidFile, "utf-8").length > 0 } catch { return false }
    }, 3000)).toBe(true)
    const backend = Number(readFileSync(fx.pidFile, "utf-8").trim())

    const code = await waitExit(child, 8000)
    expect(code).toBe(0)

    // The backend must not survive the proxy.
    expect(await waitFor(() => {
      try { process.kill(backend, 0); return false } catch { return true }
    }, 4000)).toBe(true)
  })

  test("an open client keeps the proxy alive until it disconnects", async () => {
    const fx = fixture()
    const { child, port, listening } = await startProxy({ idleMs: 800, childPath: fx.childPath, pidFile: fx.pidFile })
    await listening

    const socket = connect({ host: "127.0.0.1", port })
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve())
      socket.once("error", reject)
    })

    // Longer than the idle window: a connected client must hold it open.
    await new Promise((resolve) => setTimeout(resolve, 2500))
    expect(child.exitCode).toBeNull()

    socket.destroy()
    expect(await waitExit(child, 8000)).toBe(0)
  }, 15000)
})
