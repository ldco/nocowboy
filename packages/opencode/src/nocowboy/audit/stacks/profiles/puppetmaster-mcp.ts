/**
 * PuppetMaster 4 must not ship a `puppetmaster` MCP entry.
 *
 * The old MCP is a dead shell: its sources were removed and it never starts.
 * PM4 is supported by this profile plus its native gates, with no extra
 * process. A declared `puppetmaster` server is a confirmed finding; a config
 * that cannot be parsed is left to the MCP audit domain, not guessed here.
 *
 * Pure: parses the in-memory file set with the shared JSONC reader.
 */

import { lineAt, normalizePath, type SourceFile } from "../../contract/domain/source"
import type { AuditFinding } from "../../finding"
import { parseAuditSource } from "../../../mcp/audit/parse"
import { riseFinding } from "../../rules/architecture/finding"
import { PM4_RULE_IDS } from "./puppetmaster-rules"

/** Project config surfaces that can declare MCP servers. */
export const PM4_CONFIG_PATHS = new Set([
  "nocowboy.json",
  "nocowboy.jsonc",
  ".nocowboy/nocowboy.json",
  ".nocowboy/nocowboy.jsonc",
  "opencode.json",
  "opencode.jsonc",
  ".opencode/opencode.json",
])

export const RETIRED_PM4_MCP = "puppetmaster"

/** Findings for every declared `puppetmaster` MCP server. */
export function scanPuppetMasterMcp(files: readonly SourceFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    const path = normalizePath(file.path)
    if (!PM4_CONFIG_PATHS.has(path)) continue
    const parsed = parseAuditSource({ source: path, text: file.source, shape: "config" })
    if (parsed.error !== undefined || !parsed.servers) continue
    if (!Object.prototype.hasOwnProperty.call(parsed.servers, RETIRED_PM4_MCP)) continue
    const index = file.source.indexOf(`"${RETIRED_PM4_MCP}"`)
    findings.push(
      riseFinding({
        ruleId: PM4_RULE_IDS.mcpEntry,
        severity: "error",
        confidence: "confirmed",
        path,
        line: index === -1 ? 1 : lineAt(file.source, index),
        symbol: `mcp:${RETIRED_PM4_MCP}`,
        message: `config declares the retired "${RETIRED_PM4_MCP}" MCP server`,
        evidence: [
          `${path}:${index === -1 ? 1 : lineAt(file.source, index)} mcp.${RETIRED_PM4_MCP}`,
          "PM4 is supported by the PuppetMaster profile and its native gates; no MCP/daemon process is needed",
        ],
      }),
    )
  }
  return findings
}
