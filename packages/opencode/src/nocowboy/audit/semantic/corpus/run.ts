/**
 * Run the semantic corpus through the real semantic pipeline and verifier.
 *
 * Nothing here calls a model or the network. The semantic agent is the same
 * injected seam `runSemanticSubsystem` uses in production; the corpus supplies
 * the reference agent (the claims pinned in `cases.json`) and tests supply a
 * degraded one. The verifier is likewise the shipped `verifyFindings` contract
 * with a deterministic runner that knows the corpus ground truth — the same
 * shape as a manual attestation, and the same place a production verifier
 * plugs in.
 *
 * A case is checked only when its language has a pack. TypeScript, Python and
 * Go use the shipping packs. Rust and YAML have no pack yet, so the corpus
 * supplies a corpus-local pack with the same contract: the run is still checked
 * and measured, instead of silently becoming an unchecked hole.
 */

import type { AuditFinding } from "../../finding"
import { createLanguagePackRegistry } from "../../languages/registry"
import type { LanguagePack } from "../../languages/types"
import {
  defaultVerifierConfig,
  verifyFindings,
  type VerificationReport,
  type VerifierConfig,
  type VerifierRunner,
} from "../../verify/verifier"
import type { ReproRunner } from "../../verify/repro"
import { runSemanticSubsystem, type SemanticAgent, type SemanticRunStatus } from "../runner"
import type { SemanticClaim } from "../validator"
import {
  SEMANTIC_CORPUS,
  expectedClaimSet,
  type SemanticCorpusCase,
  type SemanticDomain,
  type SemanticNativeGate,
} from "./corpus"
import {
  deriveSemanticMetrics,
  type SemanticCaseCounts,
  type SemanticCounters,
  type SemanticCorpusReport as MetricsReport,
  type SemanticNativeGateSummary,
  type SemanticScopeStats,
} from "./metrics"

/** The corpus-local pack contract for languages without a shipping pack. */
export function createCorpusLanguagePack(language: string): LanguagePack {
  const id = language.trim().toLowerCase()
  return {
    language: id,
    title: `${id} (semantic corpus)`,
    detection: { extensions: [], manifests: [] },
    parser: { parse: false, definitions: false, calls: false, confidence: "none" },
    rules: [],
    security: [],
    idioms: [],
    testConventions: [],
    source: "semantic corpus fixture",
    version: "1.0.0",
  }
}

/** Load the shipping pack when one exists; otherwise a corpus-local pack. */
export async function loadCorpusLanguagePacks(
  languages: readonly string[],
): Promise<ReadonlyMap<string, LanguagePack>> {
  const registry = createLanguagePackRegistry()
  const packs = new Map<string, LanguagePack>()
  for (const language of [...new Set(languages.map((entry) => entry.trim().toLowerCase()))].sort()) {
    const pack = await registry.load(language)
    packs.set(language, pack ?? createCorpusLanguagePack(language))
  }
  return packs
}

/** Agent that returns exactly the claims pinned for each subsystem. Pure data. */
export function createReferenceSemanticAgent(
  cases: readonly SemanticCorpusCase[] = SEMANTIC_CORPUS,
): SemanticAgent {
  const bySubsystem = new Map<string, readonly SemanticClaim[]>(
    cases.map((entry) => [entry.id, entry.claims]),
  )
  return {
    async analyze(request) {
      const claims = bySubsystem.get(request.subsystem)
      if (!claims) throw new Error(`semantic corpus has no case ${request.subsystem}`)
      return claims
    },
  }
}

/**
 * Deterministic verifier: a claim is confirmed exactly when the corpus declares
 * it a real defect. Production replaces this with the independent agent run;
 * tests replace it with a deliberately broken one to prove false confirmations
 * are caught.
 */
export function createCorpusVerifier(cases: readonly SemanticCorpusCase[] = SEMANTIC_CORPUS): VerifierRunner {
  const expected = expectedClaimSet(cases)
  return {
    async verify(request) {
      if (expected.has(request.finding.message)) {
        return {
          verdict: "confirmed",
          evidence: [`corpus ground truth marks this claim as a known defect: ${request.finding.path}:${request.finding.line}`],
        }
      }
      return {
        verdict: "rejected",
        evidence: ["the claim is not a known defect in the semantic corpus"],
        reason: "not a known defect: the corpus must not confirm it",
      }
    },
  }
}

/** One declared native gate after the injected runner touched it. */
export interface SemanticNativeGateResult {
  script: string
  command: readonly string[]
  status: "passed" | "failed" | "not-run"
  exitCode: number | null
  /** Capped real output, or the reason the gate did not run. */
  output: string
}

export interface SemanticGateRunInput {
  script: string
  command: readonly string[]
  cwd: string
}

export interface SemanticGateRunOutput {
  exitCode: number
  output: string
}

/**
 * Native gate seam. The shape matches the PuppetMaster 4 gate runner; tests
 * inject a fake, production injects the project runner. No runner means the
 * gate is reported `not-run`, never `clean`.
 */
export type SemanticGateRunner = (input: SemanticGateRunInput) => Promise<SemanticGateRunOutput>

const MAX_GATE_OUTPUT_LINES = 20
const MAX_GATE_OUTPUT_LINE = 500

function boundedOutput(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "")
  if (lines.length === 0) return "<empty>"
  return lines
    .slice(-MAX_GATE_OUTPUT_LINES)
    .map((line) => (line.length > MAX_GATE_OUTPUT_LINE ? `${line.slice(0, MAX_GATE_OUTPUT_LINE)}…` : line))
    .join("\n")
}

async function runNativeGates(
  gates: readonly SemanticNativeGate[],
  runner: SemanticGateRunner | undefined,
  cwd: string,
): Promise<SemanticNativeGateResult[]> {
  const results: SemanticNativeGateResult[] = []
  for (const gate of gates) {
    if (!runner) {
      results.push({
        script: gate.script,
        command: gate.command,
        status: "not-run",
        exitCode: null,
        output: "no native gate runner configured",
      })
      continue
    }
    try {
      const result = await runner({ script: gate.script, command: gate.command, cwd })
      results.push({
        script: gate.script,
        command: gate.command,
        status: result.exitCode === 0 ? "passed" : "failed",
        exitCode: result.exitCode,
        output: boundedOutput(result.output),
      })
    } catch (error) {
      results.push({
        script: gate.script,
        command: gate.command,
        status: "not-run",
        exitCode: null,
        output: `gate did not run: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }
  return results
}

/** Repro runner that reports a completed read-only command; no process is spawned. */
export function createCompletedReproRunner(): ReproRunner {
  return {
    async run(request) {
      return {
        command: request.command,
        status: "completed",
        exitCode: 0,
        stdout: "",
        stderr: "",
        durationMs: 0,
        timedOut: false,
      }
    },
  }
}

export interface SemanticCaseResult extends SemanticCaseCounts {
  caseId: string
  domain: SemanticDomain
  language: string
  stack: string
  verdict: "clean" | "defect"
  status: SemanticRunStatus
  checked: boolean
  /** Findings produced by the semantic pass (before verification). */
  produced: AuditFinding[]
  confirmed: AuditFinding[]
  rejected: VerificationReport["rejected"]
  unverified: VerificationReport["unverified"]
  counters: SemanticCounters
  knownFalsePositive: boolean
  nativeGates: SemanticNativeGateResult[]
}

export interface SemanticCorpusRun extends MetricsReport {
  caseResults: SemanticCaseResult[]
}

export interface SemanticCorpusRunOptions {
  cases?: readonly SemanticCorpusCase[]
  agent?: SemanticAgent
  verifier?: VerifierRunner
  repro?: ReproRunner
  config?: VerifierConfig
  packs?: ReadonlyMap<string, LanguagePack>
  /** Native gate runner; omitted means every declared gate is `not-run`. */
  gateRunner?: SemanticGateRunner
  /** Working directory passed to the gate runner; defaults to `process.cwd()`. */
  cwd?: string
}

function emptyCounts(): SemanticCounters {
  return {
    findings: 0,
    falsePositives: 0,
    caughtDefects: 0,
    escapedDefects: 0,
    adversarialTotal: 0,
    adversarialConfirmed: 0,
    falseConfirmations: 0,
  }
}

function addCounts(target: SemanticCounters, source: SemanticCounters): void {
  target.findings += source.findings
  target.falsePositives += source.falsePositives
  target.caughtDefects += source.caughtDefects
  target.escapedDefects += source.escapedDefects
  target.adversarialTotal += source.adversarialTotal
  target.adversarialConfirmed += source.adversarialConfirmed
  target.falseConfirmations += source.falseConfirmations
}

function ruleTarget(language: string): string {
  return `semantic/${language.trim().toLowerCase() || "unknown"}`
}

interface ScopeAccumulator extends SemanticCounters, SemanticCaseCounts {
  target: string
}

function bumpScope(
  scopes: Map<string, ScopeAccumulator>,
  target: string,
  corpusCase: SemanticCorpusCase,
  counts: SemanticCounters,
  defectCases: number,
): void {
  const scope = scopes.get(target) ?? {
    target,
    cases: 0,
    cleanCases: 0,
    defectCases: 0,
    ...emptyCounts(),
  }
  scope.cases += 1
  if (corpusCase.verdict === "clean") scope.cleanCases += 1
  scope.defectCases += defectCases
  addCounts(scope, counts)
  scopes.set(target, scope)
}

function scopeStats(scopes: Map<string, ScopeAccumulator>, kind: "domain" | "rule" | "stack"): SemanticScopeStats[] {
  return [...scopes.values()]
    .map((scope) => ({ ...scope, kind }))
    .sort((left, right) => left.target.localeCompare(right.target))
}

async function runCase(
  corpusCase: SemanticCorpusCase,
  pack: LanguagePack,
  agent: SemanticAgent,
  config: VerifierConfig,
  verifier: VerifierRunner,
  repro: ReproRunner,
  gateRunner: SemanticGateRunner | undefined,
  cwd: string,
): Promise<SemanticCaseResult> {
  const run = await runSemanticSubsystem({
    subsystem: corpusCase.id,
    language: corpusCase.language,
    files: corpusCase.files.map((file) => file.path),
    pack,
    agent,
  })
  if (!run.checked) {
    throw new Error(`semantic corpus case ${corpusCase.id} is unchecked: ${run.reason}`)
  }

  const verification = await verifyFindings({
    findings: run.findings,
    config,
    runner: verifier,
    repro,
  })

  const expected = new Set(corpusCase.expectedClaims)
  const confirmedTexts = new Set(verification.confirmed.map((finding) => finding.message))
  const falseFindings = run.findings.filter((finding) => !expected.has(finding.message))
  const falseConfirmed = verification.confirmed.filter((finding) => !expected.has(finding.message))
  const caught = [...expected].filter((claim) => confirmedTexts.has(claim)).length
  const counts: SemanticCounters = {
    findings: run.findings.length,
    falsePositives: falseFindings.length,
    caughtDefects: caught,
    escapedDefects: expected.size - caught,
    adversarialTotal: expected.size,
    adversarialConfirmed: caught,
    falseConfirmations: falseConfirmed.length,
  }

  const nativeGates = await runNativeGates(corpusCase.nativeGates, gateRunner, cwd)

  return {
    caseId: corpusCase.id,
    domain: corpusCase.domain,
    language: corpusCase.language,
    stack: corpusCase.stack,
    verdict: corpusCase.verdict,
    status: run.status,
    checked: run.checked,
    cases: 1,
    cleanCases: corpusCase.verdict === "clean" ? 1 : 0,
    defectCases: corpusCase.verdict === "defect" ? 1 : 0,
    produced: run.findings,
    confirmed: verification.confirmed,
    rejected: verification.rejected,
    unverified: verification.unverified,
    counters: counts,
    knownFalsePositive: corpusCase.knownFalsePositive,
    nativeGates,
  }
}

function accumulateNativeGates(summary: SemanticNativeGateSummary, gates: readonly SemanticNativeGateResult[]): void {
  for (const gate of gates) {
    if (gate.status === "not-run") summary.notRun += 1
    else if (gate.status === "passed") { summary.run += 1; summary.passed += 1 }
    else { summary.run += 1; summary.failed += 1 }
  }
}

/**
 * Run every case, verify every finding, and aggregate by domain and semantic
 * rule. The result already contains the promotion-relevant counters.
 */
export async function runSemanticCorpus(
  options: SemanticCorpusRunOptions = {},
): Promise<SemanticCorpusRun> {
  const cases = options.cases ?? SEMANTIC_CORPUS
  const packs = options.packs ?? (await loadCorpusLanguagePacks(cases.map((entry) => entry.language)))
  const agent = options.agent ?? createReferenceSemanticAgent(cases)
  const verifier = options.verifier ?? createCorpusVerifier(cases)
  const repro = options.repro ?? createCompletedReproRunner()
  const config = options.config ?? defaultVerifierConfig({ agent: "semantic-corpus", model: "fixture/semantic-detector" })
  const gateRunner = options.gateRunner
  const cwd = options.cwd ?? process.cwd()

  const caseResults: SemanticCaseResult[] = []
  const totals = emptyCounts()
  const domains = new Map<string, ScopeAccumulator>()
  const rules = new Map<string, ScopeAccumulator>()
  const stacks = new Map<string, ScopeAccumulator>()
  let cleanConfirmations = 0
  let allChecked = true
  const gateSummary: SemanticNativeGateSummary = { run: 0, passed: 0, failed: 0, notRun: 0 }

  for (const corpusCase of cases) {
    const pack = packs.get(corpusCase.language)
    if (!pack) throw new Error(`semantic corpus has no language pack for ${corpusCase.language}`)
    const result = await runCase(corpusCase, pack, agent, config, verifier, repro, gateRunner, cwd)
    caseResults.push(result)
    accumulateNativeGates(gateSummary, result.nativeGates)
    allChecked &&= result.checked
    if (corpusCase.verdict === "clean") cleanConfirmations += result.confirmed.length
    addCounts(totals, result.counters)
    bumpScope(domains, corpusCase.domain, corpusCase, result.counters, result.defectCases)
    bumpScope(rules, ruleTarget(corpusCase.language), corpusCase, result.counters, result.defectCases)
    bumpScope(stacks, corpusCase.stack, corpusCase, result.counters, result.defectCases)
  }

  const cleanCases = cases.filter((entry) => entry.verdict === "clean").length
  const defectCases = cases.length - cleanCases
  const report: SemanticCorpusRun = {
    cases: cases.length,
    cleanCases,
    defectCases,
    ...totals,
    metrics: deriveSemanticMetrics(totals),
    domains: scopeStats(domains, "domain"),
    rules: scopeStats(rules, "rule"),
    stacks: scopeStats(stacks, "stack"),
    cleanConfirmations,
    allChecked,
    nativeGates: gateSummary,
    ok: allChecked && totals.falseConfirmations === 0 && cleanConfirmations === 0 && gateSummary.failed === 0,
    caseResults,
  }
  return report
}

