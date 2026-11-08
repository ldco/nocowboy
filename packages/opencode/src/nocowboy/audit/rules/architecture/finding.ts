/**
 * Finding construction for the RISE architecture domain.
 *
 * Every RISE check writes the shared `AuditFinding` contract. Confidence is
 * honest: a structural measurement (an exported `let` in a config module, an
 * undeclared import) is `confirmed`; a policy judgement that needs context (a
 * committed build artifact) is `hypothesis`.
 *
 * Pure: no filesystem.
 */

import { createFinding, type AuditFinding, type FindingConfidence, type FindingSeverity } from "../../finding"

const RISE_RULE_VERSION = "1.0.0"
const RISE_REPRO = "nocowboy audit rise"

export function riseFinding(input: {
  ruleId: string
  severity: FindingSeverity
  confidence: FindingConfidence
  path: string
  line: number
  message: string
  evidence: string[]
  symbol?: string
  language?: string
}): AuditFinding {
  return createFinding({
    language: input.language ?? "any",
    ruleId: input.ruleId,
    ruleVersion: RISE_RULE_VERSION,
    severity: input.severity,
    confidence: input.confidence,
    detector: "deterministic",
    path: input.path,
    line: input.line,
    ...(input.symbol !== undefined ? { symbol: input.symbol } : {}),
    evidence: input.evidence,
    repro: RISE_REPRO,
    message: input.message,
  })
}
