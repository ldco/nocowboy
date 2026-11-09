import { describe, expect, it } from "bun:test"
import { proxyArgvForOtherPort, proxyArgvMatches } from "@/nocowboy/mcp/lifecycle"

// nocowboy_change: a pid file survives reboots and Linux reuses PIDs, so
// `kill(pid, 0)` alone made a dead proxy look alive. startOne() then skipped the
// spawn, port 9210 stayed closed and the session silently lost nutausik_* tools.
describe("proxyArgvMatches", () => {
  const proxy = "/home/u/.nocowboy/bin/proxy-standalone.mjs"

  it("accepts the real proxy bound to the requested port", () => {
    expect(proxyArgvMatches(["node", proxy, "9210", "node /x/nutausik/dist/index.js --serve"], 9210)).toBe(true)
  })

  it("rejects an unrelated live process that reused the stale pid", () => {
    expect(proxyArgvMatches(["kworker/u16:2-events"], 9210)).toBe(false)
    expect(proxyArgvMatches(["/usr/bin/node", "/home/u/app/server.js"], 9210)).toBe(false)
  })

  it("rejects another proxy that owns a different port", () => {
    expect(proxyArgvMatches(["node", proxy, "9207", "npx -y @upstash/context7-mcp"], 9210)).toBe(false)
  })
})

// A pid file is keyed by server name, not port. When the port changes, the old
// proxy is invisible to status() and a new one starts — so the old one must be
// detected by its own argv and stopped, or every changed port leaks one MCP.
describe("proxyArgvForOtherPort", () => {
  const proxy = "/home/u/.nocowboy/bin/proxy-standalone.mjs"

  it("detects the same proxy name bound to a different port", () => {
    expect(proxyArgvForOtherPort(["node", proxy, "9207", "cmd"], 9210)).toBe(true)
  })

  it("ignores a proxy already bound to the requested port", () => {
    expect(proxyArgvForOtherPort(["node", proxy, "9210", "cmd"], 9210)).toBe(false)
  })

  it("ignores a stranger that reused the pid", () => {
    expect(proxyArgvForOtherPort(["kworker/u16:2-events"], 9210)).toBe(false)
  })
})
