/**
 * Start pass for the MCP audit. Explicit (`--start`) because it spawns proxies.
 * A failure is a finding, never a silent disable.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { Launcher } from "../launcher"
import { McpLifecycle, waitForPort } from "../lifecycle"
import { withTimeout } from "../../../util/timeout"
import { finalise } from "./static"
import { errorMessage } from "./parse"
import type { McpAuditReport, McpFinding, McpServerReport } from "./types"

const HANDSHAKE_TIMEOUT_MS = 5_000
const START_TIMEOUT_MS = 8_000
const PROBE_TIMEOUT_MS = 1_500

function isLoopback(url: string): boolean {
  try {
    const host = new URL(url).hostname
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]"
  } catch {
    return false
  }
}

/**
 * MCP `initialize` + `tools/list`. The proxy closes its listener when the child
 * dies, so this is the honest liveness check — a bare TCP probe passes against a
 * half-dead proxy.
 */
export async function handshake(url: string, timeoutMs = HANDSHAKE_TIMEOUT_MS): Promise<{ ok: boolean; reason: string }> {
  const client = new Client({ name: "nocowboy-mcp-audit", version: "1.0.0" })
  const transport = new StreamableHTTPClientTransport(new URL(url))
  try {
    await withTimeout(
      (async () => {
        await client.connect(transport)
        await client.listTools(undefined, { timeout: timeoutMs })
      })(),
      timeoutMs,
      `MCP handshake timed out after ${timeoutMs}ms`,
    )
    return { ok: true, reason: `handshake ok (${url})` }
  } catch (error) {
    return { ok: false, reason: `handshake failed (${url}): ${errorMessage(error)}` }
  } finally {
    await client.close().catch(() => {})
  }
}

/**
 * Start an enabled server if needed, then prove it answers. A server that was
 * already running is handshaken without being restarted.
 */
export async function ensureServerRunning(server: McpServerReport): Promise<{ ok: boolean; reason: string }> {
  if (!server.enabled) return { ok: false, reason: "disabled; not required to run" }
  if (server.status === "retired" || server.status === "invalid") return { ok: false, reason: server.reason }
  if (server.url && !isLoopback(server.url)) return handshake(server.url)

  if (server.url) {
    const probe = await handshake(server.url, PROBE_TIMEOUT_MS)
    if (probe.ok) return probe
  }

  const command = server.command ?? (await Launcher.command(server.name))
  if (!command) {
    return { ok: false, reason: `no launch command for "${server.name}": package not installed and no default` }
  }

  try {
    await McpLifecycle.startOne(server.name, command, server.port)
  } catch (error) {
    return { ok: false, reason: `start failed: ${errorMessage(error)}` }
  }

  const listening = await waitForPort(server.port, START_TIMEOUT_MS)
  if (!listening) return { ok: false, reason: `port ${server.port} did not accept connections after ${START_TIMEOUT_MS}ms` }
  if (!server.url) return { ok: true, reason: `proxy listening on 127.0.0.1:${server.port}` }
  return handshake(server.url)
}

/** Append start findings. A failure marks the server `not-started`; it never disables it. */
export async function checkStartup(
  report: McpAuditReport,
  ensureRunning: (server: McpServerReport) => Promise<{ ok: boolean; reason: string }> = ensureServerRunning,
): Promise<McpAuditReport> {
  const findings: McpFinding[] = [...report.findings]
  const servers: McpServerReport[] = []

  for (const server of report.servers) {
    if (!server.enabled || server.status === "retired" || server.status === "invalid") {
      servers.push(server)
      continue
    }
    const result = await ensureRunning(server)
    if (result.ok) {
      servers.push({ ...server, status: "ok", reason: result.reason })
    } else {
      findings.push({ source: server.source, server: server.name, kind: "not-starting", severity: "error", reason: result.reason })
      servers.push({ ...server, status: "not-started", reason: result.reason })
    }
  }

  return finalise(servers, findings)
}
