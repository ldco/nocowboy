import type { McpAuditReport } from "./types"

/** Human-readable report: every declaration with its status and reason. */
export function formatReport(report: McpAuditReport): string {
  const lines: string[] = [`MCP audit — ${report.servers.length} server declaration(s)`]
  for (const server of report.servers) {
    const icon = server.status === "ok" ? "✓" : server.status === "disabled" ? "○" : "✗"
    lines.push(`  ${icon} ${server.name} [${server.status}] ${server.transport} ${server.target || "-"}`)
    lines.push(`      ${server.reason}`)
    lines.push(`      ${server.source}`)
  }

  const errors = report.findings.filter((item) => item.severity === "error").length
  const warnings = report.findings.filter((item) => item.severity === "warning").length

  if (report.findings.length === 0) {
    lines.push("Findings: none")
  } else {
    lines.push(`Findings (${report.findings.length}):`)
    for (const item of report.findings) {
      lines.push(`  ${item.severity === "error" ? "✗" : "!"} [${item.kind}] ${item.server || "(config)"} — ${item.reason}`)
      lines.push(`      ${item.source}`)
    }
  }

  lines.push(
    `Summary: ${report.servers.length} server(s), ${errors} error(s), ${warnings} warning(s) — ${report.ok ? "clean" : "FAILED"}`,
  )
  return lines.join("\n")
}
