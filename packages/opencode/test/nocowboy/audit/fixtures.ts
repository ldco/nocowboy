import { createFinding, type AuditFinding, type FindingInput } from "../../../src/nocowboy/audit/finding"

export function finding(overrides: Partial<FindingInput> = {}): AuditFinding {
  return createFinding({
    language: "typescript",
    ruleId: "quality-ratchet/as-any",
    ruleVersion: "1.0.0",
    severity: "warning",
    confidence: "confirmed",
    detector: "deterministic",
    path: "packages/opencode/src/foo.ts",
    line: 10,
    evidence: ["`as any` at packages/opencode/src/foo.ts:10"],
    repro: "bun scripts/quality-ratchet.ts",
    message: "Type escape hatch `as any`",
    symbol: "Foo.bar",
    ...overrides,
  })
}
