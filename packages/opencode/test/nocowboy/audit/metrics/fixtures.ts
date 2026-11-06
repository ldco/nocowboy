import type { AuditRunRecord } from "../../../../src/nocowboy/audit/metrics/types"
import type {
  Mutation,
  MutationKind,
  VerifyDirective,
  VerifySetSpec,
} from "../../../../src/nocowboy/audit/rules/renar"

export function positiveVerify(overrides: Partial<VerifyDirective> = {}): VerifyDirective {
  return { type: "test", path: "test/happy-path.test.ts", ...overrides }
}

export function negativeVerify(overrides: Partial<VerifyDirective> = {}): VerifyDirective {
  return { type: "test", path: "test/rejects-invalid-input.test.ts", ...overrides }
}

export function spec(overrides: Partial<VerifySetSpec> = {}): VerifySetSpec {
  return {
    id: "SR-1",
    path: "docs/specs/sr-1.md",
    line: 1,
    verify: [positiveVerify(), negativeVerify()],
    ...overrides,
  }
}

export function mutation(kind: MutationKind = "boolean", overrides: Partial<Mutation> = {}): Mutation {
  return {
    id: "m1",
    kind,
    path: "packages/opencode/src/example.ts",
    line: 5,
    find: "const enabled = true",
    replace: "const enabled = false",
    testCommand: "bun test test/nocowboy/audit/metrics/example.test.ts",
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
