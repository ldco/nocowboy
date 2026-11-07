/**
 * Audit report rendering.
 *
 * `toSarif` emits SARIF 2.1.0 so findings can be consumed by GitHub code
 * scanning, IDEs, and any other SARIF-aware tool. `renderText` is the human
 * view: severity, confidence and evidence all visible on every finding.
 *
 * Pure: no filesystem, no engine.
 */

import type { AuditCoverage } from "./registry"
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

export interface TextOptions {
  coverage?: AuditCoverage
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

interface GroupedTextOptions extends TextOptions {
  /** Languages the registry has at least one rule for. */
  withRules?: readonly string[]
  /** Detected languages with no registered rule: an explicit coverage hole. */
  withoutRules?: readonly string[]
}

/**
 * Language-grouped report. The flat report is still available for callers that
 * want one chronological listing; this view makes a per-language filter legible
 * and names languages that have no rule at all instead of folding them into
 * silence.
 */
export function renderTextGrouped(findings: readonly AuditFinding[], options: GroupedTextOptions = {}): string {
  const groups = groupFindingsByLanguage(findings)
  const lines: string[] = []
  if (findings.length === 0) {
    lines.push("audit: no findings")
  } else {
    lines.push(`audit: ${findings.length} finding(s) in ${groups.length} language(s)`)
    for (const group of groups) {
      lines.push("")
      lines.push(`[${group.language}] ${group.findings.length} finding(s)`)
      for (const finding of group.findings) {
        lines.push("")
        lines.push(...findingLines(finding))
      }
    }
  }
  lines.push(...coverageLines(options))
  if (options.withRules && options.withRules.length > 0) {
    lines.push(`coverage: languages with rules: ${options.withRules.join(", ")}`)
  }
  if (options.withoutRules && options.withoutRules.length > 0) {
    lines.push(`coverage: languages without rules: ${options.withoutRules.join(", ")}`)
  }
  return lines.join("\n")
}
