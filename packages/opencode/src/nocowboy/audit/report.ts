/**
 * Audit report rendering.
 *
 * `toSarif` emits SARIF 2.1.0 so findings can be consumed by GitHub code
 * scanning, IDEs, and any other SARIF-aware tool. `renderText` is the human
 * view: severity, confidence and evidence all visible on every finding.
 *
 * Pure: no filesystem, no engine.
 */

import type { AuditFinding, FindingSeverity } from "./finding"
import { renderMetrics } from "./metrics/report"
import type { MetricsReport } from "./metrics/types"

export interface SarifTool {
  driver: {
    name: string
    version: string
    informationUri?: string
    rules: SarifRule[]
  }
}

export interface SarifRule {
  id: string
  name: string
  shortDescription: { text: string }
  defaultConfiguration: { level: SarifLevel }
  properties: {
    language: string
    ruleId: string
    version: string
    detector: string
  }
}

export type SarifLevel = "none" | "note" | "warning" | "error"

export interface SarifResult {
  ruleId: string
  ruleIndex: number
  level: SarifLevel
  message: { text: string }
  locations: Array<{
    physicalLocation: {
      artifactLocation: { uri: string }
      region: { startLine: number }
    }
  }>
  properties: {
    language: string
    severity: FindingSeverity
    confidence: string
    detector: string
    ruleVersion: string
    evidence: string[]
    repro: string
  }
}

export interface SarifLog {
  $schema: string
  version: "2.1.0"
  runs: Array<{
    tool: SarifTool
    results: SarifResult[]
    /** SARIF property bag; carries audit metrics when a history is supplied. */
    properties?: Record<string, unknown>
  }>
}

export interface SarifOptions {
  /** Tool version reported in `runs[].tool.driver.version`. */
  toolVersion?: string
  /** Tool homepage. */
  informationUri?: string
}

const SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json"
const DEFAULT_TOOL_NAME = "NoCowboy Audit"
const DEFAULT_TOOL_VERSION = "1.0.0"

const SARIF_LEVEL: Record<FindingSeverity, SarifLevel> = {
  info: "note",
  warning: "warning",
  error: "error",
  critical: "error",
}

/** Repository path -> URI reference: forward slashes, each segment encoded. */
export function pathToUri(path: string): string {
  const normalized = path.replace(/\\/g, "/")
  return normalized
    .split("/")
    .map((segment) => (segment === "" ? "" : encodeURIComponent(segment)))
    .join("/")
}

function sarifRuleId(finding: AuditFinding): string {
  return `${finding.language}/${finding.ruleId}`
}

function buildRules(findings: readonly AuditFinding[]): SarifRule[] {
  const byId = new Map<string, SarifRule>()
  for (const finding of findings) {
    const id = sarifRuleId(finding)
    if (byId.has(id)) continue
    byId.set(id, {
      id,
      name: finding.ruleId,
      shortDescription: { text: finding.ruleId },
      defaultConfiguration: { level: SARIF_LEVEL[finding.severity] },
      properties: {
        language: finding.language,
        ruleId: finding.ruleId,
        version: finding.ruleVersion,
        detector: finding.detector,
      },
    })
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
}

/**
 * Convert findings to a SARIF 2.1.0 log. Rule ids are language-qualified
 * (`typescript/quality-ratchet/as-any`) because the registry keys rules by
 * `(language, ruleId)`; the raw rule id stays in `properties.ruleId`.
 */
export function toSarif(findings: readonly AuditFinding[], options: SarifOptions = {}): SarifLog {
  const rules = buildRules(findings)
  const indexById = new Map(rules.map((rule, index) => [rule.id, index]))
  return {
    $schema: SARIF_SCHEMA,
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: DEFAULT_TOOL_NAME,
            version: options.toolVersion ?? DEFAULT_TOOL_VERSION,
            ...(options.informationUri ? { informationUri: options.informationUri } : {}),
            rules,
          },
        },
        results: findings.map((finding) => {
          const ruleId = sarifRuleId(finding)
          return {
            ruleId,
            ruleIndex: indexById.get(ruleId) ?? 0,
            level: SARIF_LEVEL[finding.severity],
            message: { text: finding.message },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: pathToUri(finding.path) },
                  region: { startLine: finding.line },
                },
              },
            ],
            properties: {
              language: finding.language,
              severity: finding.severity,
              confidence: finding.confidence,
              detector: finding.detector,
              ruleVersion: finding.ruleVersion,
              evidence: [...finding.evidence],
              repro: finding.repro,
            },
          }
        }),
      },
    ],
  }
}

/** Structural coverage shape: the report needs the language rows only. */
interface TextCoverage {
  languages: Array<{ language: string; findings: number; sources: string[] }>
}

export interface TextOptions {
  coverage?: TextCoverage
  /** Audit-quality metrics and their comparison baseline. */
  metrics?: MetricsReport
}

/** Lines describing one finding; shared by the flat and language-grouped views. */
function findingLines(finding: AuditFinding): string[] {
  const lines: string[] = []
  lines.push(`${finding.path}:${finding.line}  ${finding.severity.toUpperCase()}  ${finding.confidence}`)
  lines.push(`  rule: ${finding.language}/${finding.ruleId}@${finding.ruleVersion} (${finding.detector})`)
  lines.push(`  message: ${finding.message}`)
  lines.push("  evidence:")
  for (const item of finding.evidence) lines.push(`    - ${item}`)
  if (finding.repro.trim()) lines.push(`  repro: ${finding.repro}`)
  return lines
}

function coverageLines(options: TextOptions): string[] {
  const lines: string[] = []
  const unknown = options.coverage?.languages.find((entry) => entry.language === "unknown")
  if (unknown) {
    lines.push("")
    lines.push(`coverage: ${unknown.findings} finding(s) in unknown language (${unknown.sources.join(", ")})`)
  }
  if (options.metrics) {
    lines.push("")
    lines.push(renderMetrics(options.metrics))
  }
  return lines
}

/** Human-readable report: every finding shows severity, confidence and evidence. */
export function renderText(findings: readonly AuditFinding[], options: TextOptions = {}): string {
  const lines: string[] = []
  if (findings.length === 0) {
    lines.push("audit: no findings")
  } else {
    lines.push(`audit: ${findings.length} finding(s)`)
    for (const finding of findings) {
      lines.push("")
      lines.push(...findingLines(finding))
    }
  }
  lines.push(...coverageLines(options))
  return lines.join("\n")
}

/** Findings grouped by their canonical language, sorted for stable output. */
export interface LanguageGroup {
  language: string
  findings: AuditFinding[]
}

export function groupFindingsByLanguage(findings: readonly AuditFinding[]): LanguageGroup[] {
  const byLanguage = new Map<string, AuditFinding[]>()
  for (const finding of findings) {
    const list = byLanguage.get(finding.language)
    if (list) list.push(finding)
    else byLanguage.set(finding.language, [finding])
  }
  return [...byLanguage.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([language, group]) => ({ language, findings: group }))
}

export interface GroupedTextOptions extends TextOptions {
  /** Languages the registry has at least one rule for. */
  withRules?: readonly string[]
  /** Detected languages with no registered rule: an explicit coverage hole. */
  withoutRules?: readonly string[]
}

/** Detail lines for one finding, without a surrounding report header. */
export function renderFindingDetail(finding: AuditFinding): string[] {
  return findingLines(finding)
}

/** One API style or database engine row in a domain report section. */
interface DomainSectionCoverage {
  id: string
  title: string
  status: "checked" | "empty" | "unchecked" | "manual"
  files: number
  findings: number
  reason?: string
}

export interface DomainSectionInput {
  /** Section heading, e.g. `api` or `db`. */
  heading: string
  /** One-line summary printed under the heading. */
  summary: string
  coverage: readonly DomainSectionCoverage[]
  findings: readonly AuditFinding[]
  /** Detected technologies with no adapter; never rendered as a pass. */
  unsupported: readonly { id: string; reason: string; files: number }[]
  /** Human-only checks (backup/restore drill); attestation, never auto-pass. */
  manual: readonly { id: string; title: string }[]
  /** Rules proven silent on their clean fixtures; only these may block. */
  blocking?: readonly string[]
  /** Cap on fully rendered findings; the remainder is counted. */
  maxFindings?: number
}

/**
 * Render one API/database domain section.
 *
 * Every finding carries its evidence lines, every unsupported technology is
 * named with its file count, and every human-only check is marked `attestation`
 * rather than omitted. The section is therefore self-contained: a reader never
 * has to know which checks the audit can perform to understand what it did not.
 */
export function renderDomainSection(input: DomainSectionInput): string[] {
  const lines: string[] = []
  lines.push(`${input.heading}: ${input.summary}`)
  lines.push("  coverage:")
  for (const entry of input.coverage) {
    const detail = entry.status === "unchecked" || entry.status === "manual" ? ` (${entry.reason ?? entry.status})` : ""
    lines.push(`    ${entry.id} [${entry.status}] ${entry.files} file(s), ${entry.findings} finding(s)${detail}`)
  }
  const visible = input.findings.slice(0, input.maxFindings ?? 40)
  lines.push(`  findings (${input.findings.length}):`)
  if (visible.length === 0) {
    lines.push("    none")
  } else {
    for (const finding of visible) {
      for (const line of findingLines(finding)) lines.push(`    ${line}`)
    }
    if (input.findings.length > visible.length) {
      lines.push(`    … ${input.findings.length - visible.length} more finding(s)`)
    }
  }
  if (input.unsupported.length > 0) {
    lines.push("  unchecked (detected, no adapter):")
    for (const entry of input.unsupported) {
      lines.push(`    ${entry.id} (${entry.files} file(s)): ${entry.reason}`)
    }
  }
  if (input.manual.length > 0) {
    lines.push("  attestation required (manual, not auto-checked):")
    for (const entry of input.manual) lines.push(`    ${entry.id}: ${entry.title}`)
  }
  if (input.blocking && input.blocking.length > 0) {
    lines.push(`  blocking (clean-fixture FP=0, proven by tests): ${[...new Set(input.blocking)].join(", ")}`)
  } else {
    lines.push("  blocking: none (no rule has proven zero false positives)")
  }
  return lines
}

/**
 * Coverage footer shared by every report shape: unknown-language warning, audit
 * metrics and the two language-coverage sides. Every report shape must name the
 * same gaps.
 */
export function renderCoverageFooter(options: GroupedTextOptions = {}): string[] {
  const lines = coverageLines(options)
  if (options.withRules && options.withRules.length > 0) {
    lines.push(`coverage: languages with rules: ${options.withRules.join(", ")}`)
  }
  if (options.withoutRules && options.withoutRules.length > 0) {
    lines.push(`coverage: languages without rules: ${options.withoutRules.join(", ")}`)
  }
  return lines
}
