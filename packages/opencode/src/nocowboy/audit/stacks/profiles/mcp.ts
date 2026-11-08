/**
 * Service / MCP profile.
 *
 * A service exposes tools over a transport (stdio, HTTP, SSE). The profile
 * instantiates S for the service surface: every tool declares an input schema,
 * every registered tool has a permission binding. The permission rule is reused
 * from the contract domain (`contract/tool-permission`) rather than copied.
 *
 * Pure: no filesystem.
 */

import {
  balancedRegion,
  extensionOf,
  lineAt,
  normalizePath,
  type SourceFile,
} from "../../contract/domain/source"
import { buildCodeMask, isCode as isCodePosition } from "../../contract/text"
import type { AuditFinding } from "../../finding"
import { RISE_RULE_IDS } from "../../rules/architecture/catalog"
import { riseFinding } from "../../rules/architecture/finding"
import { declaresAny, hasFileNamed, sourceMatches } from "./manifest"
import type { ProfileDefinition, ProfileScanResult } from "./types"

const MCP_DEPENDENCIES = ["@modelcontextprotocol/sdk", "fastmcp", "mcp-server", "@modelcontextprotocol/server"] as const
const MCP_CONFIG_FILES = ["mcp.json", ".mcp.json", "mcp-config.json"] as const
const TOOL_REGISTRATION = /\b(?:server\.tool|registerTool|Tool\.define)\s*(?:<[^>]*>)?\s*\(/g
const DECLARATION_PREFIX = /(?:function|const|let|var)\s+$/
const SCHEMA_MARKER = /\b(?:inputSchema|outputSchema|parameters|schema)\s*:|z\.object\s*\(|\bzod\b/
const CONTRACT_PERMISSION_RULE = "contract/tool-permission"

function isCode(path: string): boolean {
  return ["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"].includes(extensionOf(path))
}

function detectMcp(files: readonly SourceFile[]): { detected: boolean; evidence: string[] } {
  const evidence: string[] = []
  const dependencies = declaresAny(files, MCP_DEPENDENCIES)
  if (dependencies.length > 0) evidence.push(`MCP dependency: ${dependencies.join(", ")}`)
  const configs = hasFileNamed(files, MCP_CONFIG_FILES)
  if (configs.length > 0) evidence.push(`MCP config: ${configs.join(", ")}`)
  const markers = sourceMatches(files, /\bserver\.tool\s*\(|\bregisterTool\s*\(|\bTool\.define\s*\(/)
  if (markers.length > 0) evidence.push(`tool registration: ${markers.slice(0, 3).join(", ")}`)
  return { detected: evidence.length > 0, evidence }
}

function toolSchemaFindings(files: readonly SourceFile[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const file of files) {
    if (!isCode(file.path)) continue
    const path = normalizePath(file.path)
    const mask = buildCodeMask(file.source, "c")
    for (const match of file.source.matchAll(TOOL_REGISTRATION)) {
      const index = match.index ?? 0
      // A registration is a call in code, never a comment, a string or a
      // `function registerTool(` declaration.
      if (!isCodePosition(mask, index)) continue
      const prefix = file.source.slice(Math.max(0, index - 32), index)
      if (DECLARATION_PREFIX.test(prefix)) continue
      const open = index + match[0].length - 1
      const region = balancedRegion(file.source, open, { open: "(", close: ")" })
      if (!region) continue
      if (SCHEMA_MARKER.test(region)) continue
      findings.push(
        riseFinding({
          ruleId: RISE_RULE_IDS.mcpToolWithoutSchema,
          severity: "error",
          confidence: "confirmed",
          path,
          line: lineAt(file.source, match.index ?? 0),
          symbol: `tool:${lineAt(file.source, match.index ?? 0)}`,
          message: "tool is registered without an input schema",
          evidence: [
            `${path}:${lineAt(file.source, match.index ?? 0)} tool registration`,
            "no inputSchema/parameters/z.object declaration in the registration",
          ],
        }),
      )
    }
  }
  return findings
}

function scanMcp(files: readonly SourceFile[]): ProfileScanResult {
  const code = files.filter((file) => isCode(file.path))
  return {
    findings: toolSchemaFindings(code),
    files: code.length,
    ranChecks: [RISE_RULE_IDS.mcpToolWithoutSchema],
  }
}

export const MCP_PROFILE: ProfileDefinition = {
  id: "mcp",
  title: "Service / MCP",
  instantiates: "S as transport trust, tool schema and per-tool permission",
  implemented: true,
  checks: [
    {
      ruleId: RISE_RULE_IDS.mcpToolWithoutSchema,
      pillar: "S",
      source: "rise",
      summary: "tool registered without an input schema",
    },
    {
      ruleId: CONTRACT_PERMISSION_RULE,
      pillar: "S",
      source: "reused",
      summary: "tool has no permission binding (contract domain)",
    },
  ],
  detect: detectMcp,
  scan: scanMcp,
}
