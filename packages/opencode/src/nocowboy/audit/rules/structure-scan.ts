/**
 * Structure audit runner.
 *
 * `scanStructureFiles` is the pure core: it takes already-read files (with AST
 * tokens and definitions when the adapter produced them) and applies the three
 * rules. `structure-project.ts` reads the audit scope and delegates, so the test
 * seam and the repository run share one code path.
 *
 * Every finding is a contract-valid `AuditFinding` with `confidence:
 * "confirmed"` — these are measurements, not inferences. A file without a
 * structured AST still gets the file-length rule; only the function rules need
 * the AST.
 */

import { createFinding, dedupeFindings, type AuditFinding } from "../finding"
import {
  countLines,
  gradeOvershoot,
  normalizeThresholds,
  StructureAuditError,
  STRUCTURE_LANGUAGE,
  STRUCTURE_REPRO,
  STRUCTURE_RULE_IDS,
  STRUCTURE_RULE_VERSION,
  type StructureAuditResult,
  type StructureFile,
  type StructureRuleId,
  type StructureScanOptions,
  type StructureThresholds,
  type TopFile,
} from "./structure"
import { measureFunctions, type FunctionMetric } from "./structure-metrics"

function structureFinding(input: {
  ruleId: StructureRuleId
  path: string
  line: number
  symbol?: string
  /** Measured magnitude the no-grow baseline compares. */
  value?: number
  severity: AuditFinding["severity"]
  message: string
  evidence: string[]
}): AuditFinding {
  return createFinding({
    language: STRUCTURE_LANGUAGE,
    ruleId: input.ruleId,
    ruleVersion: STRUCTURE_RULE_VERSION,
    severity: input.severity,
    confidence: "confirmed",
    detector: "deterministic",
    path: input.path,
    line: input.line,
    ...(input.symbol ? { symbol: input.symbol } : {}),
    ...(input.value !== undefined ? { value: input.value } : {}),
    evidence: input.evidence,
    repro: STRUCTURE_REPRO,
    message: input.message,
  })
}

function fileFinding(path: string, lines: number, limit: number): AuditFinding {
  return structureFinding({
    ruleId: STRUCTURE_RULE_IDS.fileLength,
    path,
    line: 1,
    value: lines,
    severity: gradeOvershoot(lines, limit),
    message: `file is ${lines} line(s), over the ${limit}-line limit`,
    evidence: [`file has ${lines} line(s)`, `threshold: ${limit} line(s)`, `over by ${lines - limit} line(s)`],
  })
}

function functionFindings(
  file: StructureFile,
  thresholds: Pick<StructureThresholds, "functionLines" | "complexity">,
  metrics: readonly FunctionMetric[],
): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const metric of metrics) {
    if (metric.lines >= thresholds.functionLines) {
      findings.push(
        structureFinding({
          ruleId: STRUCTURE_RULE_IDS.functionLength,
          path: file.path,
          line: metric.line,
          symbol: metric.name,
          value: metric.lines,
          severity: gradeOvershoot(metric.lines, thresholds.functionLines),
          message: `function \`${metric.name}\` is ${metric.lines} line(s), over the ${thresholds.functionLines}-line limit`,
          evidence: [
            `${metric.kind} \`${metric.name}\` spans ${metric.line}-${metric.endLine}`,
            `threshold: ${thresholds.functionLines} line(s)`,
          ],
        }),
      )
    }
    if (metric.complexity >= thresholds.complexity) {
      findings.push(
        structureFinding({
          ruleId: STRUCTURE_RULE_IDS.cyclomaticComplexity,
          path: file.path,
          line: metric.line,
          symbol: metric.name,
          value: metric.complexity,
          severity: gradeOvershoot(metric.complexity, thresholds.complexity),
          message: `function \`${metric.name}\` has cyclomatic complexity ${metric.complexity}, over the ${thresholds.complexity} limit`,
          evidence: [
            `${metric.kind} \`${metric.name}\` at ${metric.line}-${metric.endLine}`,
            `decision points counted: ${metric.complexity - 1}`,
            `threshold: ${thresholds.complexity}`,
          ],
        }),
      )
    }
  }
  return findings
}

/** Scan already-read files; the pure core of the project run. */
export function scanStructureFiles(
  files: readonly StructureFile[],
  options: StructureScanOptions = {},
): StructureAuditResult {
  const thresholds = normalizeThresholds(options.thresholds)
  const top = options.topFiles ?? 20
  if (!Number.isInteger(top) || top <= 0) {
    throw new StructureAuditError(`topFiles must be a positive integer, got ${String(top)}`)
  }
  const findings: AuditFinding[] = []
  const topFiles: TopFile[] = []
  let totalLines = 0
  let structuredFiles = 0
  for (const file of files) {
    const lines = countLines(file.source)
    totalLines += lines
    topFiles.push({ path: file.path, lines, overThreshold: lines >= thresholds.fileLines })
    if (lines >= thresholds.fileLines) findings.push(fileFinding(file.path, lines, thresholds.fileLines))
    if (!file.tokens || !file.definitions) continue
    structuredFiles += 1
    findings.push(...functionFindings(file, thresholds, measureFunctions(file.tokens, file.definitions)))
  }
  const unique = dedupeFindings(findings).sort(
    (a, b) => a.ruleId.localeCompare(b.ruleId) || a.path.localeCompare(b.path) || a.line - b.line || a.id.localeCompare(b.id),
  )
  topFiles.sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path))
  return {
    findings: unique,
    thresholds,
    topFiles: topFiles.slice(0, top),
    stats: { files: files.length, structuredFiles, lines: totalLines, findings: unique.length, durationMs: 0 },
  }
}

