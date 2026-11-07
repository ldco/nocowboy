export type McpFindingKind =
  | "invalid-config"
  | "invalid-entry"
  | "retired"
  | "missing-launch-path"
  | "missing-package"
  | "invalid-url"
  | "duplicate"
  | "not-starting"
  | "retired-shell"

export interface McpFinding {
  source: string
  /** Server name, or "" for a document-level problem (unparseable config). */
  server: string
  kind: McpFindingKind
  severity: "error" | "warning"
  reason: string
}

export type McpServerStatus = "ok" | "disabled" | "retired" | "invalid" | "not-started"

export interface McpServerReport {
  name: string
  source: string
  enabled: boolean
  transport: "local" | "remote" | "invalid"
  vendor: string | null
  /** Launch command (local/launch.json) or URL (remote); "" when invalid. */
  target: string
  url: string | null
  command: string | null
  port: number
  status: McpServerStatus
  reason: string
}

export interface McpAuditReport {
  servers: McpServerReport[]
  findings: McpFinding[]
  ok: boolean
}

/** One config surface: a nocowboy config document or a launch.json map. */
export interface AuditSource {
  source: string
  text: string
  /** `launch` sources are a flat `{ name: { command } }` map. Default: `config`. */
  shape?: "config" | "launch"
}

export interface AuditOptions {
  /** Whether `@nocowboy/mcp-<name>` (or `<name>`) is installed. */
  packageInstalled?: (name: string) => Promise<boolean>
  fileExists?: (file: string) => boolean
}

export interface ParsedSource {
  servers?: Record<string, unknown>
  error?: string
}

export interface McpRemoval {
  source: string
  name: string
  reason: string
}

export interface RunMcpAuditOptions {
  root: string
  /** Extra config files, relative to `root` or absolute. */
  configs?: string[]
  /** Discover the standard project config files (`nocowboy.json`, `.nocowboy/nocowboy.jsonc`, …). */
  includeProject?: boolean
  /** Scan this global config directory too (normally `Global.Path.config`). */
  userConfigDir?: string
  /** launch.json to audit (normally `~/.nocowboy/mcp/launch.json`). */
  launchFile?: string
  /** Retired shells directory; defaults to `<root>/packaging/mcp-servers`. */
  packagesDir?: string
  start?: boolean
  fix?: boolean
  packageInstalled?: (name: string) => Promise<boolean>
  ensureRunning?: (server: McpServerReport) => Promise<{ ok: boolean; reason: string }>
  fileExists?: (file: string) => boolean
}

export interface RunMcpAuditResult {
  files: string[]
  report: McpAuditReport
  removed: McpRemoval[]
  backups: string[]
}
