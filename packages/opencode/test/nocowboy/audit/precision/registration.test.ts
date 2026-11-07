import { describe, expect, test } from "bun:test"
import { coreRegistry, InvalidAuditRuleError, withPrecisionPolicy } from "../../../../src/nocowboy/audit/registry"
import { createFinding } from "../../../../src/nocowboy/audit/finding"
import {
  PrecisionGateError,
  assertBlockingCoverage,
  scanCleanCorpus,
  type CorpusScan,
} from "../../../../src/nocowboy/audit/precision"
import type { BlockingRuleSpec } from "../../../../src/nocowboy/audit/precision"
import type { AuditRule } from "../../../../src/nocowboy/audit/registry"

const rule = (overrides: Partial<AuditRule> = {}): AuditRule => ({
  language: "typescript",
  id: "example/blocking",
  version: "1.0.0",
  scope: "src/**/*.ts",
  detector: "deterministic",
  autofixable: false,
  ...overrides,
})

describe("registration refuses an unproven blocking rule", () => {
  test("a blocking rule without a clean-corpus case throws at register time", () => {
    const registry = coreRegistry()
    expect(() => registry.register(rule({ blocking: true }))).toThrow(InvalidAuditRuleError)
    expect(() => registry.register(rule({ blocking: true }))).toThrow("clean-corpus case id")
  })

  test("an empty clean-corpus declaration throws", () => {
    const registry = coreRegistry()
    expect(() => registry.register(rule({ blocking: true, cleanCorpus: [] }))).toThrow("clean-corpus case id")
    expect(() => registry.register(rule({ blocking: true, cleanCorpus: [" "] }))).toThrow("clean-corpus case id")
  })

  test("a non-blocking rule needs no corpus declaration", () => {
    const registry = coreRegistry()
    expect(() => registry.register(rule())).not.toThrow()
  })
})

describe("the precision gate proves the corpus, not just the shape", () => {
  const policy: BlockingRuleSpec[] = [
    { language: "typescript", ruleId: "example/blocking", cleanCorpus: ["ts-pack-clean"], fpBudget: 0 },
  ]

  function registryWithBlocking(): ReturnType<typeof coreRegistry> {
    const registry = coreRegistry()
    registry.register(rule({ blocking: true, cleanCorpus: ["ts-pack-clean"] }))
    return registry
  }

  test("a missing clean-corpus case is rejected", async () => {
    const scan = await scanCleanCorpus()
    const badPolicy: BlockingRuleSpec[] = [
      { language: "typescript", ruleId: "example/blocking", cleanCorpus: ["does-not-exist"], fpBudget: 0 },
    ]
    expect(() => assertBlockingCoverage(registryWithBlocking(), scan, { policy: badPolicy })).toThrow(
      PrecisionGateError,
    )
    expect(() => assertBlockingCoverage(registryWithBlocking(), scan, { policy: badPolicy })).toThrow(
      "unknown clean-corpus case",
    )
  })

  test("a dirty clean-corpus case is rejected", async () => {
    const scan = await scanCleanCorpus()
    const dirty: CorpusScan = {
      ...scan,
      findings: [
        ...scan.findings,
        {
          caseId: "ts-pack-clean",
          finding: createFinding({
            language: "typescript",
            ruleId: "example/blocking",
            ruleVersion: "1.0.0",
            severity: "critical",
            confidence: "confirmed",
            detector: "deterministic",
            path: "src/app.ts",
            line: 1,
            evidence: ["synthetic regression"],
            repro: "bun test",
            message: "synthetic false positive",
          }),
        },
      ],
    }
    expect(() => assertBlockingCoverage(registryWithBlocking(), dirty, { policy })).toThrow(
      "produced 1 finding(s) on its clean-corpus cases",
    )
  })

  test("a blocking rule absent from the policy is rejected", async () => {
    const scan = await scanCleanCorpus()
    const registry = registryWithBlocking()
    expect(() => assertBlockingCoverage(registry, scan, { policy: [] })).toThrow(
      "registered as blocking but is absent from the precision policy",
    )
  })

  test("a policy rule that is not registered is rejected", async () => {
    const scan = await scanCleanCorpus()
    expect(() => assertBlockingCoverage(coreRegistry(), scan, { policy })).toThrow("is not registered")
  })

  test("withPrecisionPolicy layers the declaration onto the catalog rule", () => {
    const annotated = withPrecisionPolicy(rule({ id: "boundary/unvalidated-input", language: "python" }))
    expect(annotated.blocking).toBe(true)
    expect(annotated.cleanCorpus).toContain("py-fastapi-typed-containers")
    const untouched = withPrecisionPolicy(rule({ id: "quality-ratchet/as-any" }))
    expect(untouched.blocking).toBeUndefined()
  })
})
