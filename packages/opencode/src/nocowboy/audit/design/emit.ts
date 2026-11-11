/**
 * Finding construction for the design domain.
 *
 * One factory keeps severity and confidence policy in one place: a structural
 * fact (a literal contrast ratio, a selector id, an empty rule) is `confirmed`;
 * a style intent (a hardcoded value, an inconsistent variant) is a
 * `hypothesis`. Every finding carries a file:line and at least one evidence
 * line, so it is actionable without re-reading the detector.
 *
 * Pure: no filesystem, no engine.
 */

import { createFinding, type AuditFinding, type FindingConfidence, type FindingSeverity } from "../finding"
import type { CssFile } from "./parse"
import { DESIGN_RULE_IDS } from "./types"

const DESIGN_RULE_VERSION = "1.0.0"
const DESIGN_REPRO = "nocowboy audit project-audit --report (design detector)"

const SEVERITY: Readonly<Record<string, FindingSeverity>> = {
  [DESIGN_RULE_IDS.tokenHardcodedRadius]: "info",
  [DESIGN_RULE_IDS.tokenHardcodedShadow]: "info",
  [DESIGN_RULE_IDS.tokenHardcodedFont]: "info",
  [DESIGN_RULE_IDS.tokenDuplicate]: "warning",
  [DESIGN_RULE_IDS.tokenDrift]: "warning",

  [DESIGN_RULE_IDS.typographyHardcodedSize]: "info",
  [DESIGN_RULE_IDS.typographyLineHeight]: "error",
  [DESIGN_RULE_IDS.typographyLongMeasure]: "warning",
  [DESIGN_RULE_IDS.typographyInconsistentScale]: "warning",

  [DESIGN_RULE_IDS.colorContrast]: "warning",

  [DESIGN_RULE_IDS.themeUnpairedForeground]: "warning",

  [DESIGN_RULE_IDS.stateMissingFocusVisible]: "warning",
  [DESIGN_RULE_IDS.stateFocusOutlineRemoved]: "error",

  [DESIGN_RULE_IDS.componentInconsistentVariant]: "warning",

  [DESIGN_RULE_IDS.layoutAdHocBreakpoint]: "warning",
  [DESIGN_RULE_IDS.layoutRootOverflowHidden]: "warning",
  [DESIGN_RULE_IDS.layoutZIndexExtreme]: "warning",
  [DESIGN_RULE_IDS.layoutZIndexScale]: "warning",

  [DESIGN_RULE_IDS.cssIdSelector]: "warning",
  [DESIGN_RULE_IDS.cssHighSpecificity]: "warning",
  [DESIGN_RULE_IDS.cssDuplicateDeclaration]: "warning",
  [DESIGN_RULE_IDS.cssRedundantDeclaration]: "info",
  [DESIGN_RULE_IDS.cssEmptyRule]: "info",
  [DESIGN_RULE_IDS.cssImportantOutsideLayer]: "warning",

  [DESIGN_RULE_IDS.visualRegression]: "error",
}

const CONFIRMED: ReadonlySet<string> = new Set([
  DESIGN_RULE_IDS.typographyLineHeight,
  DESIGN_RULE_IDS.colorContrast,
  DESIGN_RULE_IDS.stateFocusOutlineRemoved,
  DESIGN_RULE_IDS.cssIdSelector,
  DESIGN_RULE_IDS.cssHighSpecificity,
  DESIGN_RULE_IDS.cssDuplicateDeclaration,
  DESIGN_RULE_IDS.cssRedundantDeclaration,
  DESIGN_RULE_IDS.cssEmptyRule,
  DESIGN_RULE_IDS.visualRegression,
])

interface DesignFindingInput {
  ruleId: string
  path: string
  line: number
  message: string
  evidence: readonly string[]
  symbol?: string
  language?: string
  severity?: FindingSeverity
  confidence?: FindingConfidence
}

export function designFinding(input: DesignFindingInput): AuditFinding {
  return createFinding({
    language: input.language ?? "css",
    ruleId: input.ruleId,
    ruleVersion: DESIGN_RULE_VERSION,
    severity: input.severity ?? SEVERITY[input.ruleId] ?? "warning",
    confidence: input.confidence ?? (CONFIRMED.has(input.ruleId) ? "confirmed" : "hypothesis"),
    detector: "deterministic",
    path: input.path,
    line: input.line,
    evidence: [...input.evidence],
    repro: DESIGN_REPRO,
    message: input.message,
    ...(input.symbol ? { symbol: input.symbol } : {}),
  })
}

export function lineOf(file: CssFile, offset: number): number {
  return file.lines.at(offset)
}

/** Compact `property: value` evidence line. */
export function declarationText(property: string, value: string): string {
  return `${property}: ${value}`
}
