/**
 * Filesystem orchestration shared by `nocowboy mcp audit` and the CI gate.
 * The core checks stay text-only; this layer discovers surfaces, reads them,
 * and (only with `fix`) rewrites declarations that can never work.
 */
import * as fs from "node:fs"
import * as fsp from "node:fs/promises"
import * as path from "node:path"
import { applyEdits, modify } from "jsonc-parser"
import { commandExists, Launcher } from "../launcher"
import { RETIRED_MCP_SERVERS } from "./constants"
import { auditSources, finalise } from "./static"
import { checkStartup } from "./start"
import type {
  AuditOptions,
  AuditSource,
  McpFinding,
  McpRemoval,
  RunMcpAuditOptions,
  RunMcpAuditResult,
} from "./types"

const PROJECT_CONFIGS = ["nocowboy.json", "nocowboy.jsonc", ".nocowboy/nocowboy.json", ".nocowboy/nocowboy.jsonc"]

export function isLaunchFile(file: string): boolean {
  return path.basename(file) === "launch.json"
}

/** Config files to audit, in deterministic order, without duplicates. */
export function discoverConfigFiles(options: RunMcpAuditOptions): string[] {
  const exists = options.fileExists ?? fs.existsSync
  const files: string[] = []
  const add = (file: string) => {
    const absolute = path.resolve(options.root, file)
    if (exists(absolute) && !files.includes(absolute)) files.push(absolute)
  }

  if (options.includeProject !== false) for (const relative of PROJECT_CONFIGS) add(relative)
  for (const file of options.configs ?? []) add(file)
  if (options.userConfigDir) {
    for (const relative of ["nocowboy.json", "nocowboy.jsonc"]) add(path.join(options.userConfigDir, relative))
  }
  if (options.launchFile) add(options.launchFile)
  return files
}

/**
 * Is `@nocowboy/mcp-<name>` (or `@nocowboy/<name>`) present? The launcher owns
 * the precedence rules; when it finds no command we still accept a workspace
 * package in an ancestor checkout (`packages/<name>/package.json`) or a package
 * in `node_modules`, because those are installable without a built `dist`.
 */
export async function firstPartyPackageInstalled(name: string, start: string): Promise<boolean> {
  const command = await Launcher.command(name)
  if (command && commandExists(command)) return true

  let dir = path.resolve(start)
  for (let depth = 0; depth < 12; depth += 1) {
    if (fs.existsSync(path.join(dir, "packages", name, "package.json"))) return true
    if (fs.existsSync(path.join(dir, "node_modules", "@nocowboy", name, "package.json"))) return true
    if (fs.existsSync(path.join(dir, "node_modules", "@nocowboy", `mcp-${name}`, "package.json"))) return true
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return false
}

function retiredShells(directory: string): string[] {
  try {
    return fs
      .readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && (RETIRED_MCP_SERVERS as readonly string[]).includes(entry.name))
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

async function readSources(files: string[]): Promise<AuditSource[]> {
  const sources: AuditSource[] = []
  for (const file of files) {
    const text = await fsp.readFile(file, "utf-8").catch(() => null)
    if (text === null) continue
    sources.push({ source: file, text, shape: isLaunchFile(file) ? "launch" : "config" })
  }
  return sources
}

/** Findings that `--fix` may delete without asking: the declaration cannot ever work. */
export function planRemovals(report: { findings: McpFinding[] }): McpRemoval[] {
  const seen = new Set<string>()
  const removals: McpRemoval[] = []
  for (const item of report.findings) {
    if (item.kind !== "retired" && item.kind !== "missing-launch-path") continue
    const key = `${item.source}\0${item.server}`
    if (!item.server || seen.has(key)) continue
    seen.add(key)
    removals.push({ source: item.source, name: item.server, reason: item.reason })
  }
  return removals
}

/** Remove `mcp.<name>` (config) or `<name>` (launch.json) while preserving JSONC formatting. */
export function removeServerDeclarations(text: string, source: string, names: string[]): string {
  let output = text
  for (const name of names) {
    const at = isLaunchFile(source) ? [name] : ["mcp", name]
    const edits = modify(output, at, undefined, { formattingOptions: { insertSpaces: true, tabSize: 2 } })
    output = applyEdits(output, edits)
  }
  return output
}

async function rewriteDead(report: { findings: McpFinding[] }) {
  const removed: McpRemoval[] = []
  const backups: string[] = []
  const removals = planRemovals(report)
  const bySource = new Map<string, string[]>()
  for (const removal of removals) {
    const names = bySource.get(removal.source) ?? []
    names.push(removal.name)
    bySource.set(removal.source, names)
  }

  for (const [source, names] of bySource) {
    const text = await fsp.readFile(source, "utf-8").catch(() => null)
    if (text === null) continue
    const next = removeServerDeclarations(text, source, names)
    if (next === text) continue
    const backup = `${source}.bak-${Date.now()}`
    await fsp.copyFile(source, backup)
    backups.push(backup)
    await fsp.writeFile(source, next)
    removed.push(...removals.filter((removal) => removal.source === source))
  }
  return { removed, backups }
}

function packagingFindings(options: RunMcpAuditOptions, report: RunMcpAuditResult["report"]) {
  const directory = options.packagesDir ?? path.join(options.root, "packaging", "mcp-servers")
  const shells = retiredShells(directory)
  if (shells.length === 0) return report
  const findings: McpFinding[] = [...report.findings]
  for (const name of shells) {
    findings.push({
      source: directory,
      server: name,
      kind: "retired-shell",
      severity: "error",
      reason: `retired shell directory "${name}" still exists under packaging/mcp-servers`,
    })
  }
  return finalise(report.servers, findings)
}

/**
 * Audit every MCP surface reachable from `root`. `fix` deletes only declarations
 * that can never work (retired names, missing absolute launch paths) and writes
 * a sibling backup before each rewrite.
 */
export async function runMcpAudit(options: RunMcpAuditOptions): Promise<RunMcpAuditResult> {
  const files = discoverConfigFiles(options)
  const auditOptions: AuditOptions = {
    fileExists: options.fileExists ?? fs.existsSync,
    packageInstalled: options.packageInstalled ?? ((name: string) => firstPartyPackageInstalled(name, options.root)),
  }

  let report = await auditSources(await readSources(files), auditOptions)
  let removed: McpRemoval[] = []
  let backups: string[] = []

  if (options.fix) {
    const rewritten = await rewriteDead(report)
    removed = rewritten.removed
    backups = rewritten.backups
    if (removed.length > 0) report = await auditSources(await readSources(files), auditOptions)
  }

  if (options.start) report = await checkStartup(report, options.ensureRunning)
  report = packagingFindings(options, report)

  return { files, report, removed, backups }
}
