#!/usr/bin/env bun
/**
 * Deterministic MCP hygiene gate.
 *
 * Fails when a shipped or project MCP declaration cannot work: a launch path
 * that does not exist, a first-party package that is not installed, a retired
 * server name, or a duplicate launch target. The runtime start check is opt-in
 * (`--start`) because it spawns proxies.
 *
 * CI and `worktree finish` can run this directly; it never touches the user's
 * home directory, so the verdict is the same on every machine.
 *
 * Usage:
 *   bun run scripts/audit-mcp-hygiene.ts            # static gate
 *   bun run scripts/audit-mcp-hygiene.ts --start    # also start + handshake enabled servers
 *   bun run scripts/audit-mcp-hygiene.ts --json     # machine-readable report
 *
 * Exit: 0 clean, 1 findings.
 */

import { join } from "node:path"
import { formatReport, runMcpAudit } from "../packages/opencode/src/nocowboy/mcp/audit"

const args = process.argv.slice(2)
const root = join(import.meta.dir, "..")

const result = await runMcpAudit({
  root,
  // The repo's own configs. `packaging/config/nocowboy.json` is the installer's
  // verbatim source; `packages/opencode/nocowboy.jsonc` is what a source
  // checkout runs with.
  configs: ["packaging/config/nocowboy.json", "packages/opencode/nocowboy.jsonc"],
  start: args.includes("--start"),
})

if (args.includes("--json")) {
  console.log(JSON.stringify({ files: result.files, report: result.report }, null, 2))
} else {
  console.log(formatReport(result.report))
}

process.exitCode = result.report.ok ? 0 : 1
