/**
 * Structure rules — file size, function size, cyclomatic complexity.
 *
 * Three deterministic rules with no LLM:
 *   - `structure/file-length` — a file with more than the line limit (default 200);
 *   - `structure/function-length` — a named function longer than its limit;
 *   - `structure/cyclomatic-complexity` — a function whose decision points
 *     exceed the limit.
 *
 * File length is pure text and covers every audited source file. Function
 * metrics need a structured AST (`structure-metrics.ts` is fed by the tree
 * parser), so a language without one has no function findings — never a guessed
 * number. Scanning lives in `structure-scan.ts`, rendering in
 * `structure-report.ts`; this module is the shared vocabulary.
 *
 * A metric is reported only when it exceeds the limit, so with the default 200
 * a 199-line file is clean and a 201-line file is not. Severity is graded by the
 * overshoot (info → warning → error), so a file just over the limit is not the
 * same signal as a file over it twice. Findings are contract-valid
 * `AuditFinding`s; legacy files are accepted by the tracked baseline
 * (`scripts/audit-structure-baseline.json`).
 */

import type { AstDefinition, AstToken } from "@nocowboy/indexing"
import type { AuditFinding, FindingDetector, FindingSeverity } from "../finding"
import { AUDIT_BASELINES } from "../baseline"

/** Structure rules are language-independent; `any` mirrors the graph convention. */
export const STRUCTURE_LANGUAGE = "any"
export const STRUCTURE_RULE_VERSION = "1.0.0"
export const STRUCTURE_REPRO = "bun scripts/structure-audit.ts"
/** Tracked baseline for files that predate the rule. */
export const STRUCTURE_BASELINE_PATH = AUDIT_BASELINES.structure

export const STRUCTURE_RULE_IDS = {
  fileLength: "structure/file-length",
  functionLength: "structure/function-length",
  cyclomaticComplexity: "structure/cyclomatic-complexity",
} as const
export type StructureRuleId = (typeof STRUCTURE_RULE_IDS)[keyof typeof STRUCTURE_RULE_IDS]

/** Structural twin of the registry rule, kept local to avoid an import cycle. */
interface StructureCatalogRule {
  language: string
  id: string
  version: string
  scope: string
  detector: FindingDetector
  autofixable: boolean
}

/** Registry entries. Appended to `CORE_RULES`; never rewritten in place. */
export const STRUCTURE_RULES: readonly StructureCatalogRule[] = [
  {
    language: STRUCTURE_LANGUAGE,
    id: STRUCTURE_RULE_IDS.fileLength,
    version: STRUCTURE_RULE_VERSION,
    scope: "audited source files; default 200-line limit",
    detector: "deterministic",
    autofixable: false,
  },
  {
    language: STRUCTURE_LANGUAGE,
    id: STRUCTURE_RULE_IDS.functionLength,
    version: STRUCTURE_RULE_VERSION,
    scope: "named functions with a structured AST; default 80-line limit",
    detector: "deterministic",
    autofixable: false,
  },
  {
    language: STRUCTURE_LANGUAGE,
    id: STRUCTURE_RULE_IDS.cyclomaticComplexity,
    version: STRUCTURE_RULE_VERSION,
    scope: "decision points in named functions; default limit 15",
    detector: "deterministic",
    autofixable: false,
  },
]

/** A metric is reported when `value > threshold`; the limit itself is allowed. */
export interface StructureThresholds {
  fileLines: number
  functionLines: number
  complexity: number
}
const DEFAULT_STRUCTURE_THRESHOLDS: StructureThresholds = { fileLines: 200, functionLines: 80, complexity: 15 }

export class StructureAuditError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "StructureAuditError"
  }
}

/** Validate overrides; a malformed threshold fails loudly instead of skipping a rule. */
export function normalizeThresholds(overrides: Partial<StructureThresholds> = {}): StructureThresholds {
  const thresholds = { ...DEFAULT_STRUCTURE_THRESHOLDS, ...overrides }
  for (const [name, value] of Object.entries(thresholds)) {
    if (!Number.isInteger(value) || value <= 0) {
      throw new StructureAuditError(`structure threshold ${name} must be a positive integer, got ${String(value)}`)
    }
  }
  return thresholds
}

/** Exact physical line count: a trailing newline does not open a new line. */
export function countLines(source: string): number {
  if (source === "") return 0
  return source.split("\n").length - (source.endsWith("\n") ? 1 : 0)
}

/** Severity by overshoot; just over the threshold the finding is informational. */
export function gradeOvershoot(value: number, threshold: number): FindingSeverity {
  if (value >= threshold * 2) return "error"
  if (value >= threshold + threshold / 2) return "warning"
  return "info"
}

/** A file already read: tokens and definitions are present only with a structured AST. */
export interface StructureFile {
  path: string
  source: string
  tokens?: readonly AstToken[]
  definitions?: readonly AstDefinition[]
}

export interface TopFile {
  path: string
  lines: number
  overThreshold: boolean
}

interface StructureAuditStats {
  files: number
  structuredFiles: number
  lines: number
  findings: number
  durationMs: number
}

export interface StructureScanOptions {
  thresholds?: Partial<StructureThresholds>
  /** How many entries `topFiles` keeps; default 20. */
  topFiles?: number
}

export interface StructureAuditResult {
  root?: string
  findings: AuditFinding[]
  thresholds: StructureThresholds
  topFiles: TopFile[]
  stats: StructureAuditStats
}
