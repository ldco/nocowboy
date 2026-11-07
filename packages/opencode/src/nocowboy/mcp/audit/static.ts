/**
 * Static MCP audit: deterministic, files only. No process is spawned and no
 * network is touched, so this pass is safe to gate every commit.
 */
import * as fs from "node:fs"
import { commandPaths } from "../launcher"
import { mcpServerPort } from "../ports"
import { isRetired } from "./constants"
import { describeEntry, parseAuditSource } from "./parse"
import type {
  AuditOptions,
  AuditSource,
  McpAuditReport,
  McpFinding,
  McpFindingKind,
  McpServerReport,
} from "./types"

function finding(
  source: string,
  server: string,
  kind: McpFindingKind,
  reason: string,
  severity: McpFinding["severity"] = "error",
): McpFinding {
  return { source, server, kind, severity, reason }
}

/** Recompute `ok` after findings were appended. */
export function finalise(servers: McpServerReport[], findings: McpFinding[]): McpAuditReport {
  return { servers, findings, ok: !findings.some((item) => item.severity === "error") }
}

function firstParty(vendor: string | null, name: string): boolean {
  return vendor === "nocowboy" || (vendor === null && name === "nutausik")
}

interface Prepared {
  report: McpServerReport
  findings: McpFinding[]
}

async function prepareEntry(
  input: AuditSource,
  name: string,
  raw: unknown,
  names: string[],
  options: AuditOptions,
): Promise<Prepared> {
  const described = describeEntry(raw, input.shape ?? "config")
  const report: McpServerReport = {
    name,
    source: input.source,
    enabled: described.enabled,
    transport: described.transport,
    vendor: described.vendor,
    target: described.url ?? described.command ?? "",
    url: described.url,
    command: described.command,
    port: mcpServerPort(name, raw, names),
    status: "ok",
    reason: "",
  }

  if (isRetired(name)) {
    const reason = `retired MCP server "${name}": the package no longer ships; remove the declaration`
    return {
      report: { ...report, status: "retired", reason: "retired server" },
      findings: [finding(input.source, name, "retired", reason)],
    }
  }

  const findings: McpFinding[] = []
  if (described.invalidReason) findings.push(finding(input.source, name, described.invalidKind, described.invalidReason))

  if (described.command) {
    const missing = commandPaths(described.command).filter((file) => !(options.fileExists ?? fs.existsSync)(file))
    if (missing.length > 0) {
      findings.push(finding(input.source, name, "missing-launch-path", `launch path does not exist: ${missing.join(", ")}`))
    }
  }

  if (
    described.transport === "remote" &&
    described.url &&
    firstParty(described.vendor, name) &&
    !(await (options.packageInstalled ?? (async () => false))(name))
  ) {
    findings.push(
      finding(
        input.source,
        name,
        "missing-package",
        `first-party package @nocowboy/mcp-${name} is not installed and no launch command exists`,
      ),
    )
  }

  return { report, findings }
}

/**
 * Two names launching the same target is a duplicate: one of them can never be
 * the server the config appears to declare. Reported inside one document; the
 * same name overridden by a higher-precedence config is normal layering.
 */
function applyDuplicates(prepared: Prepared[], source: string): void {
  const byTarget = new Map<string, string[]>()
  for (const item of prepared) {
    if (!item.report.target || item.report.status === "retired") continue
    const owners = byTarget.get(item.report.target) ?? []
    owners.push(item.report.name)
    byTarget.set(item.report.target, owners)
  }
  for (const [target, owners] of byTarget) {
    if (owners.length < 2) continue
    for (const owner of owners) {
      const item = prepared.find((entry) => entry.report.name === owner)
      if (!item) continue
      const other = owners.filter((name) => name !== owner).join(", ")
      item.findings.push(finding(source, owner, "duplicate", `launch target is already used by ${other}: ${target}`))
    }
  }
}

function settle(item: Prepared, shape: "config" | "launch"): void {
  const { report } = item
  if (report.status === "retired") return
  const [first] = item.findings
  if (first) {
    report.status = "invalid"
    report.reason = first.reason
  } else if (!report.enabled) {
    report.status = "disabled"
    report.reason = "declared with enabled=false; starts on demand"
  } else {
    report.status = "ok"
    report.reason = shape === "launch" ? "launch command resolves" : "enabled; launch path and package verified"
  }
}

/** Audit every declaration in the supplied documents. */
export async function auditSources(sources: AuditSource[], options: AuditOptions = {}): Promise<McpAuditReport> {
  const servers: McpServerReport[] = []
  const findings: McpFinding[] = []

  for (const input of sources) {
    const parsed = parseAuditSource(input)
    if (!parsed.servers) {
      findings.push(finding(input.source, "", "invalid-config", parsed.error ?? "unparseable config"))
      continue
    }

    const names = Object.keys(parsed.servers)
    const prepared: Prepared[] = []
    for (const [name, raw] of Object.entries(parsed.servers)) {
      prepared.push(await prepareEntry(input, name, raw, names, options))
    }
    applyDuplicates(prepared, input.source)
    for (const item of prepared) {
      settle(item, input.shape ?? "config")
      servers.push(item.report)
      findings.push(...item.findings)
    }
  }

  return finalise(servers, findings)
}
