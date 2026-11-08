import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFinding } from "@/nocowboy/audit/finding"
import type { AuditWorkflowResult } from "@/nocowboy/audit/workflow"
import {
  releaseVerify,
  type ReleaseVerifyDeps,
  type VerifyPayload,
} from "../../../../../scripts/audit-release-verify"

const CONFIRMED = createFinding({
  language: "typescript",
  ruleId: "graph/dead-exports",
  ruleVersion: "1.0.0",
  severity: "warning",
  confidence: "confirmed",
  detector: "deterministic",
  path: "src/a.ts",
  line: 1,
  symbol: "unused",
  evidence: ["exported as `unused`"],
  repro: "bun scripts/graph-audit.ts",
  message: "export `unused` has no consumer",
})

const SECOND = createFinding({
  language: "typescript",
  ruleId: "graph/unreachable-symbols",
  ruleVersion: "1.0.0",
  severity: "warning",
  confidence: "confirmed",
  detector: "deterministic",
  path: "src/b.ts",
  line: 2,
  symbol: "orphan",
  evidence: ["no reference from any entry point"],
  repro: "bun scripts/graph-audit.ts",
  message: "symbol `orphan` is unreachable",
})

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "release-verify-"))
  mkdirSync(join(root, "docs", "attestations", "9.9.9"), { recursive: true })
  return root
}

function workflow(findings = [CONFIRMED]): AuditWorkflowResult {
  return {
    mode: "full",
    root: ".",
    findings: [...findings],
    groups: [],
    coverage: { languages: [], unknownLanguages: [], findings: findings.length },
    withRules: ["typescript"],
    withoutRules: [],
    targets: findings.length > 0 ? ["src/a.ts"] : [],
    changed: [],
    graph: {
      findings: findings.length,
      stats: { files: 1, structuredFiles: 1, findings: findings.length, selfReexports: 0, durationMs: 1 },
      selfReexports: { statements: 0, files: [] },
    },
    precision: { ok: true, cases: 1, false: 0, downgraded: [] },
    sections: { confirmed: [...findings], hypothesis: [], unchecked: [] },
    stacks: {
      findings: [],
      detection: { stacks: [], unsupported: [], packages: 0 },
      coverage: [],
      rules: [],
      prompts: [],
    },
    uncoveredChanged: [],
    incomplete: false,
    exitCode: 0,
    ratchet: {
      ok: true,
      exitCode: 0,
      comparison: { newFindings: [], legacyFindings: [...findings], fixed: [], unseen: [], outOfScope: [], ok: true },
      blockers: [],
      belowThreshold: [],
      hypothesis: [],
      counts: { baseline: findings.length, current: findings.length, new: 0, legacy: findings.length, fixed: 0 },
    },
  }
}

function attestation(ids: string[], verdict: "confirmed" | "rejected" = "confirmed"): string {
  return JSON.stringify({
    verifier: { agent: "reviewer", model: "moonshotai/kimi-k3" },
    detector: { agent: "worker", model: "deepseek/deepseek-v4-flash" },
    attestations: ids.map((findingId) => ({
      findingId,
      verdict,
      evidence: ["checked by hand"],
      ...(verdict === "rejected" ? { reason: "the finding does not reproduce" } : {}),
      witness: "reviewer",
      at: "2026-11-07T00:00:00Z",
    })),
  })
}

function decided(findings: readonly typeof CONFIRMED[]): VerifyPayload {
  return {
    totals: { findings: findings.length, confirmed: findings.length, rejected: 0, unverified: 0 },
    precision: findings.length === 0 ? null : 1,
    unverified: [],
  }
}

function deps(payload?: VerifyPayload): ReleaseVerifyDeps {
  return {
    runWorkflow: async () => workflow(),
    ...(payload ? { verify: async () => payload } : {}),
  }
}

describe("audit release verify", () => {
  test("a missing attestation file marks every confirmed finding explicitly", async () => {
    const root = fixture()
    const result = await releaseVerify({ root, version: "9.9.9" }, deps())

    expect(result.code).toBe(0)
    expect(result.report.supplied).toBe(false)
    expect(result.report.confirmed).toBe(1)
    expect(result.report.missing.map((entry) => entry.id)).toEqual([CONFIRMED.id])
    expect(result.text).toContain("1 confirmed finding(s) have no independent verdict")
  })

  test("--require-verdicts turns the missing file into a failure", async () => {
    const root = fixture()
    const result = await releaseVerify({ root, version: "9.9.9", requireVerdicts: true }, deps())
    expect(result.code).toBe(1)
  })

  test("a filled attestation file runs the audit verify engine and reports verdicts", async () => {
    const root = fixture()
    const path = join(root, "docs", "attestations", "9.9.9", "audit-confirmed.json")
    writeFileSync(path, attestation([CONFIRMED.id]))

    let called = false
    const result = await releaseVerify(
      { root, version: "9.9.9", requireVerdicts: true },
      {
        runWorkflow: async () => workflow(),
        verify: async (input) => {
          called = true
          expect(input.attestations).toBe(path)
          return decided(input.findings as (typeof CONFIRMED)[])
        },
      },
    )

    expect(called).toBe(true)
    expect(result.code).toBe(0)
    expect(result.report.supplied).toBe(true)
    expect(result.report.missing).toEqual([])
    expect(result.report.totals.confirmed).toBe(1)
  })

  test("--require-verdicts fails when a confirmed finding has no recorded verdict", async () => {
    const root = fixture()
    const path = join(root, "docs", "attestations", "9.9.9", "audit-confirmed.json")
    writeFileSync(path, attestation([CONFIRMED.id]))

    const result = await releaseVerify(
      { root, version: "9.9.9", requireVerdicts: true },
      {
        runWorkflow: async () => workflow([CONFIRMED, SECOND]),
        verify: async () => ({
          totals: { findings: 2, confirmed: 1, rejected: 0, unverified: 1 },
          precision: 1,
          unverified: [{ finding: SECOND, reason: "no attestation for finding" }],
        }),
      },
    )

    expect(result.code).toBe(1)
    expect(result.report.missing.map((entry) => entry.id)).toEqual([SECOND.id])
    expect(result.text).toContain("1 confirmed finding(s) have no recorded verdict")
  })

  test("--check refuses an attestation file that names a stale finding", async () => {
    const root = fixture()
    const path = join(root, "docs", "attestations", "9.9.9", "audit-confirmed.json")
    writeFileSync(path, attestation(["af_00000000000000000000000000000000"]))

    const result = await releaseVerify(
      { root, version: "9.9.9", check: true },
      { runWorkflow: async () => workflow(), verify: async () => decided([CONFIRMED]) },
    )

    expect(result.code).toBe(1)
    expect(result.report.stale).toEqual(["af_00000000000000000000000000000000"])
    expect(result.text).toContain("not in this tree")
  })

  test("--print-template emits a valid skeleton for the version-keyed file", async () => {
    const root = fixture()
    const result = await releaseVerify({ root, version: "9.9.9", printTemplate: true }, deps())
    const parsed = JSON.parse(result.text) as {
      verifier: { agent: string }
      detector: { agent: string; model: string }
      attestations: unknown[]
    }
    expect(result.code).toBe(0)
    expect(parsed.detector.agent).not.toBe(parsed.verifier.agent)
    expect(parsed.attestations).toEqual([])
    expect(result.report.missing.map((entry) => entry.id)).toEqual([CONFIRMED.id])
  })
})
