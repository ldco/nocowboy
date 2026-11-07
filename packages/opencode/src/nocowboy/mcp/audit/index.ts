/**
 * MCP hygiene audit — a dead declaration must not outlive its package.
 *
 * Static pass: retired names, missing launch paths, missing first-party
 * packages, invalid URLs, duplicate targets. Start pass (`--start`): an enabled
 * server must answer an MCP handshake. `runMcpAudit` owns the filesystem
 * surfaces and the `--fix` rewrite.
 */
export { RETIRED_MCP_SERVERS } from "./constants"
export {
  discoverConfigFiles,
  firstPartyPackageInstalled,
  isLaunchFile,
  planRemovals,
  removeServerDeclarations,
  runMcpAudit,
} from "./files"
export { parseAuditSource } from "./parse"
export { formatReport } from "./report"
export { auditSources } from "./static"
export { checkStartup, ensureServerRunning, handshake } from "./start"
export type {
  AuditOptions,
  AuditSource,
  McpAuditReport,
  McpFinding,
  McpFindingKind,
  McpRemoval,
  McpServerReport,
  McpServerStatus,
  ParsedSource,
  RunMcpAuditOptions,
  RunMcpAuditResult,
} from "./types"
