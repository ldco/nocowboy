import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  NOCOWBOY_PROFILES,
  RISE_TAGS,
  SEMANTIC_CORPUS,
  SEMANTIC_DOMAINS,
  parseSemanticCorpus,
  type SemanticCorpusCase,
} from "../../../../src/nocowboy/audit/semantic/corpus/corpus"
import {
  compareSemanticTrend,
  createSemanticTrendRecord,
  evaluatePromotion,
  type SemanticCorpusReport,
  type SemanticTrendRecord,
} from "../../../../src/nocowboy/audit/semantic/corpus/metrics"
import {
  createReferenceSemanticAgent,
  runSemanticCorpus,
  type SemanticCorpusRun,
  type SemanticGateRunInput,
  type SemanticGateRunOutput,
  type SemanticGateRunner,
  type SemanticNativeGateResult,
} from "../../../../src/nocowboy/audit/semantic/corpus/run"
import {
  parseSemanticTrend,
  semanticTrendPath,
  serializeSemanticTrend,
} from "../../../../src/nocowboy/audit/semantic/corpus/trend"
import { runSemanticCorpusCommand } from "../../../../src/nocowboy/audit/semantic/corpus/cli"
import type { SemanticClaim } from "../../../../src/nocowboy/audit/semantic/validator"
import type { SemanticAgentRequest } from "../../../../src/nocowboy/audit/semantic/runner"
import type { VerifierRunner } from "../../../../src/nocowboy/audit/verify/verifier"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nocowboy-semantic-corpus-"))
  roots.push(dir)
  return dir
}

function capture(): { io: { out: (text: string) => void; err: (text: string) => void }; out: string[]; err: string[] } {
  const out: string[] = []
  const err: string[] = []
  return { io: { out: (text) => out.push(text), err: (text) => err.push(text) }, out, err }
}

let cached: Promise<SemanticCorpusRun> | undefined
function referenceRun(): Promise<SemanticCorpusRun> {
  cached ??= runSemanticCorpus()
  return cached
}

function findBySubsystem(run: SemanticCorpusRun, id: string) {
  const result = run.caseResults.find((entry) => entry.caseId === id)
  if (!result) throw new Error(`missing case result ${id}`)
  return result
}

/**
 * A degraded "new prompt/model": it emits an extra claim on a clean case and
 * drops the known defect from a defect case. Both are realistic regressions, and
 * both must show up in the metrics.
 */
function degradedAgent(cases: readonly SemanticCorpusCase[]) {
  const reference = createReferenceSemanticAgent(cases)
  const dropId = "security/ts-express-sql-injection"
  const addId = "code-quality/ts-kiss-clean"
  return {
    async analyze(request: SemanticAgentRequest) {
      if (request.subsystem === dropId) return []
      const claims = [...((await reference.analyze(request)) as SemanticClaim[])]
      if (request.subsystem === addId) {
        const corpusCase = cases.find((entry) => entry.id === addId)
        if (!corpusCase) throw new Error("missing clean regression case")
        claims.push({
          claim: "A fabricated regression claim on clean code",
          file: corpusCase.files[0]!.path,
          line: 1,
          evidence: ["the degraded fixture emits this to simulate a prompt regression"],
          repro: "bun test",
          confidence: "hypothesis",
        })
      }
      return claims
    },
  }
}

describe("semantic corpus structure", () => {
  test("covers every domain with both a clean and a defect case", () => {
    for (const domain of SEMANTIC_DOMAINS) {
      const cases = SEMANTIC_CORPUS.filter((entry) => entry.domain === domain)
      expect(cases.some((entry) => entry.verdict === "clean")).toBe(true)
      expect(cases.some((entry) => entry.verdict === "defect")).toBe(true)
    }
    for (const domain of ["security", "legal", "devops", "api-db"]) {
      expect(SEMANTIC_CORPUS.some((entry) => entry.domain === domain)).toBe(true)
    }
  })

  test("covers the JS/TS and Python/Go/Rust StackPacks", () => {
    const stacks = new Set(SEMANTIC_CORPUS.map((entry) => entry.stack))
    for (const stack of [
      "nextjs",
      "sveltekit",
      "nuxt",
      "react",
      "express",
      "fastify",
      "nest",
      "hono",
      "koa",
      "fastapi",
      "nethttp",
      "gin",
      "axum",
      "puppetmaster-4",
    ]) {
      expect(stacks.has(stack)).toBe(true)
    }
    const pm4 = SEMANTIC_CORPUS.find((entry) => entry.stack === "puppetmaster-4")
    expect(pm4?.verdict).toBe("clean")
    expect(pm4?.nativeGates.length).toBeGreaterThan(0)
  })

  test("covers RISE/PM4 pillars and the NoCowboy profiles", () => {
    const rise = new Set(SEMANTIC_CORPUS.flatMap((entry) => entry.profile.rise))
    for (const tag of RISE_TAGS) expect(rise.has(tag)).toBe(true)
    const profiles = new Set(SEMANTIC_CORPUS.flatMap((entry) => entry.profile.nocowboy))
    for (const profile of NOCOWBOY_PROFILES) expect(profiles.has(profile)).toBe(true)
  })

  test("rejects a defect case without an expected claim", () => {
    const defect = SEMANTIC_CORPUS.find((entry) => entry.verdict === "defect")
    if (!defect) throw new Error("the corpus has no defect case")
    const invalid = { cases: [{ ...defect, id: "invalid", expectedClaims: [] }] }
    expect(() => parseSemanticCorpus(invalid)).toThrow(/requires expectedClaims/)
  })
})

describe("reference run", () => {
  test("every case is checked and every known defect is confirmed", async () => {
    const run = await referenceRun()
    expect(run.allChecked).toBe(true)
    expect(run.escapedDefects).toBe(0)
    expect(run.caughtDefects).toBe(run.adversarialTotal)
    expect(run.metrics.der.value).toBe(0)
    expect(run.metrics.adr.value).toBe(1)
  })

  test("clean cases produce no confirmed finding", async () => {
    const run = await referenceRun()
    expect(run.cleanConfirmations).toBe(0)
    for (const result of run.caseResults) {
      if (result.verdict === "clean") expect(result.confirmed).toEqual([])
    }
  })

  test("known false-positive fixtures are caught by the verifier", async () => {
    const run = await referenceRun()
    const fixtures = SEMANTIC_CORPUS.filter((entry) => entry.knownFalsePositive)
    expect(fixtures.length).toBeGreaterThan(0)
    for (const fixture of fixtures) {
      const result = findBySubsystem(run, fixture.id)
      expect(result.produced.length).toBeGreaterThan(0)
      expect(result.confirmed).toEqual([])
      expect(result.rejected.length).toBeGreaterThan(0)
    }
    expect(run.falsePositives).toBe(
      SEMANTIC_CORPUS.filter((entry) => entry.verdict === "clean").reduce((sum, entry) => sum + entry.claims.length, 0),
    )
  })

  test("PM4 native gates pass through the injected fake runner", async () => {
    const calls: SemanticGateRunInput[] = []
    const gateRunner: SemanticGateRunner = async (input: SemanticGateRunInput): Promise<SemanticGateRunOutput> => {
      calls.push(input)
      return { exitCode: 0, output: `${input.script}: ok` }
    }
    const run = await runSemanticCorpus({ gateRunner })
    const pm4 = findBySubsystem(run, "rise/pm4-native-gates")
    const gates: SemanticNativeGateResult[] = pm4.nativeGates
    expect(gates).toHaveLength(7)
    expect(pm4.nativeGates.every((gate) => gate.status === "passed")).toBe(true)
    expect(calls.map((call) => call.script)).toEqual([
      "check",
      "lint",
      "validate:pm4",
      "validate:ui",
      "validate:deps",
      "test:security",
      "test:budgets",
    ])
    expect(run.nativeGates).toEqual({ run: 7, passed: 7, failed: 0, notRun: 0 })
    expect(run.ok).toBe(true)
  })

  test("declared native gates are not-run without a runner, never silently clean", async () => {
    const run = await referenceRun()
    const pm4 = findBySubsystem(run, "rise/pm4-native-gates")
    expect(pm4.nativeGates.every((gate) => gate.status === "not-run")).toBe(true)
    expect(run.nativeGates.notRun).toBe(7)
  })

  test("a failing native gate fails the run and blocks every promotion", async () => {
    const run = await runSemanticCorpus({
      gateRunner: async (input) => ({
        exitCode: input.script === "test:security" ? 1 : 0,
        output: input.script === "test:security" ? "security test failed" : "ok",
      }),
    })
    expect(run.nativeGates.failed).toBe(1)
    expect(run.ok).toBe(false)
    expect(evaluatePromotion(run).every((entry) => !entry.promotable)).toBe(true)
  })

  test("metrics are deterministic and the persisted payload has no timestamp", async () => {
    const run = await referenceRun()
    const first = createSemanticTrendRecord(run)
    const second = createSemanticTrendRecord(run)
    expect(second).toEqual(first)
    const json = serializeSemanticTrend([first])
    expect(serializeSemanticTrend([second])).toBe(json)
    expect(json).not.toContain('"at"')
    expect(json).not.toContain('"date"')
    expect(parseSemanticTrend(json)).toEqual([first])
  })
})

describe("promotion gate", () => {
  test("a scope with a false positive cannot become blocking", async () => {
    const decisions = evaluatePromotion(await referenceRun())
    const security = decisions.find((entry) => entry.kind === "domain" && entry.target === "security")
    expect(security?.promotable).toBe(false)
    expect(security?.reasons.some((reason) => reason.includes("false positive"))).toBe(true)
    const typescript = decisions.find((entry) => entry.kind === "rule" && entry.target === "semantic/typescript")
    expect(typescript?.promotable).toBe(false)
  })

  test("a clean scope with complete evidence is promotable", async () => {
    const decisions = evaluatePromotion(await referenceRun())
    const apiDb = decisions.find((entry) => entry.kind === "domain" && entry.target === "api-db")
    expect(apiDb?.promotable).toBe(true)
  })

  test("a verifier that confirms a false claim blocks every scope", async () => {
    const confirmAll: VerifierRunner = {
      async verify() {
        return { verdict: "confirmed", evidence: ["forced confirmation"] }
      },
    }
    const run = await runSemanticCorpus({ verifier: confirmAll })
    expect(run.falseConfirmations).toBeGreaterThan(0)
    expect(run.cleanConfirmations).toBeGreaterThan(0)
    expect(run.ok).toBe(false)
    const decisions = evaluatePromotion(run)
    expect(decisions.every((entry) => !entry.promotable)).toBe(true)
  })
})

describe("metric regression", () => {
  test("a new prompt/model that adds a false positive and drops a defect degrades the metrics", async () => {
    const baseline = createSemanticTrendRecord(await referenceRun())
    const degradedReport = await runSemanticCorpus({ agent: degradedAgent(SEMANTIC_CORPUS) })
    const degraded = createSemanticTrendRecord(degradedReport)
    const comparison = compareSemanticTrend(degraded, baseline)
    expect(comparison.regressed).toBe(true)
    expect(comparison.degraded.sort()).toEqual(["adr", "der", "fpsr"])
    expect(degraded.falsePositives).toBeGreaterThan(baseline.falsePositives)
    expect(degraded.escapedDefects).toBeGreaterThan(baseline.escapedDefects)
  })

  test("re-running the reference agent is stable, not a regression", async () => {
    const baseline = createSemanticTrendRecord(await referenceRun())
    const again = createSemanticTrendRecord(await runSemanticCorpus({ agent: createReferenceSemanticAgent() }))
    const comparison = compareSemanticTrend(again, baseline)
    expect(comparison.regressed).toBe(false)
    expect(comparison.degraded).toEqual([])
  })
})

describe("one-command corpus run and persisted trend", () => {
  test("prints metrics, persists the artifact and is idempotent", async () => {
    const root = tempDir()
    const first = capture()
    const code = await runSemanticCorpusCommand({ root }, first.io)
    expect(code).toBe(0)
    const text = first.out.join("\n")
    expect(text).toContain("semantic corpus:")
    expect(text).toContain("FPSR")
    expect(text).toContain("DER")
    expect(text).toContain("ADR")
    expect(text).toContain("promotable")

    const path = semanticTrendPath(root)
    expect(existsSync(path)).toBe(true)
    const firstBytes = readFileSync(path, "utf-8")
    expect(parseSemanticTrend(firstBytes)).toHaveLength(1)

    const second = capture()
    expect(await runSemanticCorpusCommand({ root }, second.io)).toBe(0)
    expect(readFileSync(path, "utf-8")).toBe(firstBytes)
  })

  test("--no-persist measures without writing the artifact", async () => {
    const root = tempDir()
    const run = capture()
    expect(await runSemanticCorpusCommand({ root, persist: false }, run.io)).toBe(0)
    expect(existsSync(semanticTrendPath(root))).toBe(false)
  })

  test("--json prints the machine-readable metrics", async () => {
    const root = tempDir()
    const run = capture()
    expect(await runSemanticCorpusCommand({ root, json: true, persist: false }, run.io)).toBe(0)
    const payload = JSON.parse(run.out.join("\n")) as {
      metrics: { fpsr: { value: number } }
      domains: unknown[]
      promotion: unknown[]
    }
    expect(payload.metrics.fpsr.value).toBeGreaterThan(0)
    expect(payload.domains.length).toBe(SEMANTIC_DOMAINS.length)
    expect(payload.promotion.length).toBeGreaterThan(0)
  })

  test("--gate fails when the current run regresses against the persisted trend", async () => {
    const root = tempDir()
    const report = await referenceRun()
    const record = createSemanticTrendRecord(report)
    const better: SemanticTrendRecord = {
      ...record,
      id: "sc_0000000000000000",
      falsePositives: 0,
      metrics: { ...record.metrics, fpsr: { value: 0, numerator: 0, denominator: record.metrics.fpsr.denominator } },
    }
    const path = semanticTrendPath(root)
    mkdirSync(join(root, ".nocowboy", "audit"), { recursive: true })
    writeFileSync(path, serializeSemanticTrend([better]))
    expect(existsSync(path)).toBe(true)

    const run = capture()
    const code = await runSemanticCorpusCommand({ root, gate: true }, run.io)
    expect(code).toBe(1)
    expect(run.err.join("\n")).toContain("gate failed")
    expect(run.err.join("\n")).toContain("fpsr")
  })
})
