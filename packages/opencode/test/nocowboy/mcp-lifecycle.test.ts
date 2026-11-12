import { describe, expect, it } from "bun:test"
import {
  artifactNewerThanStart,
  launchTokens,
  proxyArgvForOtherPort,
  proxyArgvMatches,
  serverScript,
} from "@/nocowboy/mcp/lifecycle"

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

// Incident 2026-11-12: the NUTAUSIK daemon answered every endpoint with
// `no such column: dedup_key` for eleven hours. The harness build id and the
// sidecar were both unchanged — the daemon was serving a stale
// `packages/nutausik/dist` from before the fix commit. The guard has to look at
// the file the daemon executes, not at the harness that started it.
describe("serverScript — the artifact a daemon runs", () => {
  it("reads the script of a node launch command", () => {
    expect(serverScript("node /r/packages/nutausik/dist/index.js")).toBe("/r/packages/nutausik/dist/index.js")
  })

  it("keeps a quoted path with spaces intact", () => {
    expect(serverScript('node "/r/my project/packages/nutausik/dist/index.js"')).toBe(
      "/r/my project/packages/nutausik/dist/index.js",
    )
    expect(launchTokens('node "/r/my project/index.js" --serve')).toEqual(["node", "/r/my project/index.js", "--serve"])
  })

  it("skips interpreter flags", () => {
    expect(serverScript("node --max-old-space-size=4096 /r/index.mjs")).toBe("/r/index.mjs")
  })

  it("accepts a bare script path", () => {
    expect(serverScript("/r/dist/index.js")).toBe("/r/dist/index.js")
  })

  it("returns nothing for a launcher that does not run a local script", () => {
    expect(serverScript("npx -y @upstash/context7-mcp")).toBeUndefined()
    expect(serverScript("bun run --cwd packages/nutausik build")).toBeUndefined()
  })
})

describe("artifactNewerThanStart", () => {
  const script = "/r/packages/nutausik/dist/index.js"

  it("flags a script rebuilt after the daemon started", () => {
    expect(artifactNewerThanStart(script, 1_000, () => 2_000)).toBe(true)
  })

  it("keeps a daemon whose script predates it", () => {
    expect(artifactNewerThanStart(script, 2_000, () => 1_000)).toBe(false)
    expect(artifactNewerThanStart(script, 2_000, () => 2_000)).toBe(false)
  })

  it("cannot prove staleness without a script or a start time", () => {
    expect(artifactNewerThanStart(undefined, 1_000, () => 2_000)).toBe(false)
    expect(artifactNewerThanStart(script, undefined, () => 2_000)).toBe(false)
    expect(artifactNewerThanStart(script, 1_000, () => undefined)).toBe(false)
  })
})
