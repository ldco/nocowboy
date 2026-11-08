/**
 * PuppetMaster 4 project profile.
 *
 * PM4 is the primary downstream project. This profile is cheap: it reads the
 * project markers and stack config, runs PM4's own native gates through an
 * injectable runner, and maps the A–G rulebook onto checks that already exist.
 * It starts no MCP server and no daemon; the retired `puppetmaster` MCP is a
 * finding when a config still declares it.
 *
 * Detection follows the current PM4 layout. `src/project/pm.config.ts` and the
 * ModuleManifest are unique markers; a fork that renamed the package is still
 * detected from the SvelteKit + Drizzle + PM4-infrastructure fingerprint. A
 * lone `svelte.config.js` is not PM4 and must not activate this profile.
 *
 * Pure detection/static scan; gates run only through `runPuppetMasterGates`.
 */

import { readFileSync } from "node:fs"
import { join } from "node:path"
import { type SourceFile } from "../../contract/domain/source"
import { loadContractTree } from "../../contract/files"
import { scanCapacitor, type CapacitorReport } from "./puppetmaster-capacitor"
import {
  planNotRunPuppetMasterGates,
  runPuppetMasterGates,
  type PuppetMasterGateReport,
  type PuppetMasterGateRunner,
} from "./puppetmaster-gates"
import { scanPuppetMasterMcp } from "./puppetmaster-mcp"
import { PM4_RULE_IDS } from "./puppetmaster-rules"
import {
  detectStackPacks,
  puppetMasterFileCount,
  scanRulebook,
  type PuppetMasterRulebookReport,
  type StackPack,
} from "./puppetmaster-stacks"
import { detectPuppetMaster } from "./puppetmaster-detect"
import type { ProfileDefinition, ProfileScanResult } from "./types"
import type {
  AuditPuppetMasterOptions,
  PuppetMasterAuditResult,
  PuppetMasterStaticAnalysis,
} from "./puppetmaster-types"

/** Files the project-level reader needs beside source and `package.json`. */
const PM4_FILE_EXTENSIONS = ["yml", "yaml", "toml", "xml", "plist", "pbxproj", "gradle", "properties"]
const PM4_FILE_BASENAMES = [
  "dockerfile",
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
  "traefik.yml",
  "traefik.yaml",
  "traefik.toml",
  "capacitor.config.json",
  "nocowboy.json",
  "nocowboy.jsonc",
  "opencode.json",
  "opencode.jsonc",
  "agents.md",
  "pm4-style-rules.md",
]

/** Pure static part of the profile: MCP absence, Capacitor literals, stacks, rulebook. */
export function analyzePuppetMasterFiles(files: readonly SourceFile[]): PuppetMasterStaticAnalysis {
  const capacitor = scanCapacitor(files)
  const mcp = scanPuppetMasterMcp(files)
  return {
    findings: [...mcp, ...capacitor.findings],
    files: puppetMasterFileCount(files),
    ranChecks: [PM4_RULE_IDS.mcpEntry, ...(capacitor.detected ? [PM4_RULE_IDS.capacitorInsecure] : [])],
    capacitor,
    stacks: detectStackPacks(files),
    rulebook: scanRulebook(files),
  }
}

/**
 * Read the files the project-level PM4 audit needs from a repository root.
 * `loadContractTree` excludes `.nocowboy/**`; the project config there is read
 * explicitly (two files, never the whole worktree directory).
 */
export function loadPuppetMasterFiles(root: string): SourceFile[] {
  const files = loadContractTree(root, {
    extraExtensions: PM4_FILE_EXTENSIONS,
    extraBasenames: PM4_FILE_BASENAMES,
  }).files
  for (const path of [".nocowboy/nocowboy.json", ".nocowboy/nocowboy.jsonc"]) {
    try {
      files.push({ path, source: readFileSync(join(root, path), "utf-8") })
    } catch {
      // The project config is optional; absence is not an audit failure.
    }
  }
  return files
}

interface RunPuppetMasterAuditOptions {
  root: string
  /** Explicit file set; defaults to reading the root. */
  files?: readonly SourceFile[]
  /** Gate execution is opt-in: only `true` spawns anything. */
  runGates?: boolean
  runner?: PuppetMasterGateRunner
  signal?: AbortSignal
  timeoutMs?: number
}

/**
 * Project-level PM4 audit. Static detection always runs; the native gates run
 * only when `runGates: true`, so a report can render the PM4 posture without
 * paying for a process. Returns `undefined` for a non-PM4 tree.
 */
export async function runPuppetMasterAudit(
  options: RunPuppetMasterAuditOptions,
): Promise<PuppetMasterAuditResult | undefined> {
  const files = options.files ?? loadPuppetMasterFiles(options.root)
  const detection = detectPuppetMaster(files)
  if (!detection.detected) return undefined
  const analysis = analyzePuppetMasterFiles(files)
  const gates = options.runGates === true
    ? await runPuppetMasterGates({
        root: options.root,
        files,
        ...(options.runner ? { runner: options.runner } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      })
    : planNotRunPuppetMasterGates(files)
  return { detection, static: analysis, gates, findings: [...analysis.findings, ...gates.findings] }
}

/** Explicit gate-running entry point; tests use this with an injected runner. */
export async function auditPuppetMaster(options: AuditPuppetMasterOptions): Promise<PuppetMasterAuditResult | undefined> {
  return runPuppetMasterAudit({ ...options, runGates: true })
}

export const PUPPETMASTER_PROFILE: ProfileDefinition = {
  id: "puppetmaster",
  title: "PuppetMaster 4 project",
  instantiates: "R as native gates; S as Capacitor/native-shell posture; KISS as no MCP process",
  implemented: true,
  checks: [
    { ruleId: PM4_RULE_IDS.gateFailed, pillar: "R", source: "rise", summary: "a native PM4 gate failed" },
    { ruleId: PM4_RULE_IDS.mcpEntry, pillar: "KISS", source: "rise", summary: "the retired puppetmaster MCP server is declared" },
    { ruleId: PM4_RULE_IDS.capacitorInsecure, pillar: "S", source: "rise", summary: "Capacitor config weakens the native shell" },
  ],
  detect: detectPuppetMaster,
  scan(files): ProfileScanResult {
    const analysis = analyzePuppetMasterFiles(files)
    return { findings: analysis.findings, files: analysis.files, ranChecks: analysis.ranChecks }
  },
}

export { PM4_RULES, PM4_RULE_IDS } from "./puppetmaster-rules"
export { detectPuppetMaster } from "./puppetmaster-detect"
export type {
  AuditPuppetMasterOptions,
  PuppetMasterAuditResult,
  PuppetMasterStaticAnalysis,
} from "./puppetmaster-types"
export {
  CAPACITOR_CONFIG_NAMES,
  type CapacitorCheck,
  type CapacitorReport,
  scanCapacitor,
} from "./puppetmaster-capacitor"
export {
  PM4_GATE_SCRIPTS,
  planNotRunPuppetMasterGates,
  planPuppetMasterGates,
  runPuppetMasterGates,
  type PuppetMasterGate,
  type PuppetMasterGateOutcome,
  type PuppetMasterGatePlan,
  type PuppetMasterGateReport,
  type PuppetMasterGateRunner,
} from "./puppetmaster-gates"
export { PuppetMasterGateDidNotRun } from "./puppetmaster-gates"
export { defaultPuppetMasterGateRunner } from "./puppetmaster-gate-runner"
export {
  PM4_AGENTS_PATH,
  PM4_RISE_FEATURE,
  PM4_RULEBOOK,
  PM4_RULEBOOK_PATH,
  type Pm4RulebookSection,
} from "./puppetmaster-rules"
export {
  detectStackPacks,
  scanRulebook,
  type PuppetMasterRulebookReport,
  type StackPack,
} from "./puppetmaster-stacks"
export { PM4_CONFIG_PATHS, RETIRED_PM4_MCP, scanPuppetMasterMcp } from "./puppetmaster-mcp"
export { renderPuppetMasterSection } from "./puppetmaster-report"
