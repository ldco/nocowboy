import type { AuditRunRecord } from "../../../../src/nocowboy/audit/metrics/types"
import type {
  Mutation,
  SpecVerification,
  VerificationCase,
} from "../../../../src/nocowboy/audit/rules/renar"

export function positive(title = "happy path"): VerificationCase {
  return { kind: "positive", title, path: `test/${title.replace(/\s+/g, "-")}.test.ts`, line: 10 }
}

export function negative(title = "rejects invalid input"): VerificationCase {
  return { kind: "negative", title, path: `test/${title.replace(/\s+/g, "-")}.test.ts`, line: 20 }
}

export function spec(overrides: Partial<SpecVerification> = {}): SpecVerification {
  return {
    id: "SR-1",
    path: "docs/specs/sr-1.md",
    line: 1,
    cases: [positive(), negative()],
    ...overrides,
  }
}

export function mutation(overrides: Partial<Mutation> = {}): Mutation {
  return {
    id: "m1",
    path: "packages/opencode/src/example.ts",
    line: 5,
    find: "const enabled = true",
    replace: "const enabled = false",
    testPath: "test/nocowboy/audit/metrics/example.test.ts",
    ...overrides,
  }
}

export function runRecord(overrides: Partial<AuditRunRecord> = {}): AuditRunRecord {
  return {
    id: "run-1",
    at: "2026-11-01T10:00:00.000Z",
    verdict: "pass",
    findings: 10,
    falsePositives: 1,
    escapedDefects: 1,
    caughtDefects: 9,
    adversarialTotal: 4,
    adversarialConfirmed: 3,
    ...overrides,
  }
}
