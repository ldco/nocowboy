#!/usr/bin/env node
import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import * as http from "node:http"

const port = Number(process.argv[2])
const cmd = process.argv.slice(3).join(" ")

if (!port || !cmd) {
  console.error("Usage: proxy-standalone.mjs <port> <command...>")
  process.exit(1)
}

function splitCmd(cmd) {
  const args = []
  let current = ""
  let inQuote = false
  for (const ch of cmd) {
    if (ch === "'" || ch === '"') { inQuote = !inQuote; continue }
    if (ch === " " && !inQuote) { if (current) { args.push(current); current = "" }; continue }
    current += ch
  }
  if (current) args.push(current)
  return args
}

const args = splitCmd(cmd)
const bin = args[0]
const binArgs = args.slice(1)

const proc = spawn(bin, binArgs, { stdio: ["pipe", "pipe", "inherit"] })
const rl = createInterface({ input: proc.stdout, crlfDelay: Infinity })
const pending = new Map()

// The proxy is spawned detached (see mcp/lifecycle.ts), so it must not outlive
// its last client forever. When no TCP client has been connected and no call is
// in flight for IDLE_MS, it stops the backend and exits. A new TUI starts it on
// demand (bootstrap), so the fixed port is still shared while sessions overlap.
const IDLE_MS = Number(process.env.NOCOWBOY_MCP_IDLE_MS ?? 15 * 60_000)
const sockets = new Set()
let active = 0
let lastActivity = Date.now()
const touch = () => { lastActivity = Date.now() }

let buf = ""
rl.on("line", (line) => {
  buf += line
  try {
    const msg = JSON.parse(buf)
    buf = ""
    const id = msg.id ?? msg.result?.id ?? msg.error?.id
    if (id !== undefined && pending.has(String(id))) {
      const p = pending.get(String(id))
      clearTimeout(p.timer)
      p.resolve(line)
      pending.delete(String(id))
    }
  } catch {}
})

function writeJSON(obj) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(obj)
    let msg
    try { msg = JSON.parse(body) } catch { reject(new Error("invalid JSON")); return }
    const id = String(msg.id ?? "")
    // Notifications (no id) are fire-and-forget — no response expected
    if (!id) {
      proc.stdin.write(body + "\n")
      resolve("")
      return
    }
    const timer = setTimeout(() => { pending.delete(id); reject(new Error("timeout")) }, 300_000)
    pending.set(id, { resolve, timer })
    proc.stdin.write(body + "\n")
  })
}

function mcpUrl(url) {
  return url === "/mcp" || url.startsWith("/mcp?") || url.startsWith("/mcp#")
}

const server = http.createServer((req, res) => {
  touch()
  if (req.method === "GET" && mcpUrl(req.url)) {
    const parsed = new URL(req.url, "http://localhost")
    const sessionId = parsed.searchParams.get("sessionId") ?? ""
    const endpoint = sessionId ? `/mcp?sessionId=${sessionId}` : "/mcp"
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    })
    res.write(`event: endpoint\ndata: ${endpoint}\n\n`)
    const keepAlive = setInterval(() => { res.write(": keepalive\n\n") }, 15_000)
    req.on("close", () => clearInterval(keepAlive))
    return
  }

  if (req.method === "POST" && mcpUrl(req.url)) {
    active += 1
    let done = false
    const finish = () => {
      if (done) return
      done = true
      active -= 1
      touch()
    }
    res.once("finish", finish)
    res.once("close", finish)
    let body = ""
    req.on("data", (chunk) => { body += chunk })
    req.on("end", () => {
      let parsed
      try { parsed = JSON.parse(body) } catch {
        res.writeHead(400, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null }))
        return
      }
      writeJSON(parsed)
        .then((response) => {
          res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" })
          res.end(response)
        })
        .catch((err) => {
          res.writeHead(500, { "Content-Type": "application/json" })
          res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: err.message }, id: parsed.id ?? null }))
        })
    })
    return
  }

  res.writeHead(404)
  res.end("Not found")
})

// Track client sockets: while a TUI is connected (including the MCP SSE
// stream), the proxy stays warm. The moment the last client goes away the idle
// timer can reclaim it.
server.on("connection", (socket) => {
  sockets.add(socket)
  touch()
  socket.on("close", () => {
    sockets.delete(socket)
    touch()
  })
})

proc.on("exit", () => server.close())
proc.on("error", (err) => console.error("[mcp-proxy] child error:", err))

function shutdown(reason) {
  console.error(`[mcp-proxy] ${reason}; shutting down`)
  server.close()
  try { proc.kill("SIGTERM") } catch {}
  setTimeout(() => {
    try { proc.kill("SIGKILL") } catch {}
    process.exit(0)
  }, 1500).unref()
}

for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => {
    try { proc.kill(sig) } catch {}
    server.close()
    process.exit(0)
  })
}

server.listen(port, "127.0.0.1", () => {
  console.error(`[mcp-proxy] listening on port ${port}`)
})

if (IDLE_MS > 0) {
  const tick = Math.max(50, Math.min(30_000, Math.floor(IDLE_MS / 2)))
  const idle = setInterval(() => {
    if (sockets.size > 0 || active > 0) return
    if (Date.now() - lastActivity < IDLE_MS) return
    clearInterval(idle)
    shutdown(`idle for ${Math.round((Date.now() - lastActivity) / 1000)}s with no clients`)
  }, tick)
  idle.unref()
}
server.on("error", (err) => {
  console.error("[mcp-proxy] failed to listen:", err)
  process.exit(1)
})
