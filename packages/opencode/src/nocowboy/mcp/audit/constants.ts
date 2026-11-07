/**
 * Servers retired by `mcp-minimize` (plus `git`, whose native service replaced
 * the MCP wrapper). Their packages no longer ship, so any declaration of one is
 * dead by construction — enabled or not.
 */
export const RETIRED_MCP_SERVERS = [
  "constitution",
  "contract-guard",
  "git",
  "hooks",
  "ncp-validator",
  "plugin-registry",
  "puppetmaster",
  "ralph",
  "score-engine",
] as const

const RETIRED = new Set<string>(RETIRED_MCP_SERVERS)

export function isRetired(name: string): boolean {
  return RETIRED.has(name)
}
