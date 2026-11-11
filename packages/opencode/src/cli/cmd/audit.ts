import type { Argv } from "yargs"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { Effect } from "effect"
import { cmd } from "./cmd"
import { parseFindings } from "@/nocowboy/audit/finding"
import { runBaselineCommand, type BaselineCommandArgs } from "@/nocowboy/audit/baseline-command"
import { parseLegalAttestationText } from "@/nocowboy/audit/legal/scanner"
import { parseUiAttestationText } from "@/nocowboy/audit/ui/scanner"
import { acceptanceExitCode, renderAcceptanceReport, runReleaseAcceptance, toAcceptanceJson } from "@/nocowboy/audit/acceptance"
import type { AuditBaselineKind } from "@/nocowboy/audit/baseline"
import {
  coreRegistry,
  type AuditRule,
  type AuditRuleRegistry,
} from "@/nocowboy/audit/registry"
import { toSarif } from "@/nocowboy/audit/report"
import { confidenceSections, renderConfidenceSections } from "@/nocowboy/audit/confidence"
import { AuditWorkflowError, buildReportCoverage, canonicalizeLanguage, renderWorkflowText, runAuditWorkflow } from "@/nocowboy/audit/workflow"
import { promoteConfirmedFindings, renderPromoteResult } from "@/nocowboy/audit/tickets"
import { createAttestedSemanticAgent } from "@/nocowboy/audit/semantic/pipeline"
import type { SemanticAgent } from "@/nocowboy/audit/semantic/runner"
import { loadSemanticSettings, loadVerifierSettings, withAuditConfig } from "@/nocowboy/audit/semantic/settings"
import {
  createLiveSemanticAgent,
  createLiveSemanticTransport,
  resolveSemanticSettings,
  semanticSettingsFromConfig,
  type SemanticSettings,
  type SemanticTransport,
} from "@/nocowboy/audit/semantic/live"
import { createReproRunner, gitTreeFingerprint } from "@/nocowboy/audit/verify/repro"
import { createLiveVerifierRunner, createLiveVerifierTransport, type VerifierTransport } from "@/nocowboy/audit/verify/live"
import { parseDetectorIdentity, parseFindingsPayload } from "@/nocowboy/audit/verify/loader"
import {
  DEFAULT_REPRO_TIMEOUT_MS,
  DEFAULT_VERIFIER_AGENT,
  DEFAULT_VERIFIER_MODEL,
  createAttestationRunner,
  parseAttestationFile,
  renderVerificationText,
  resolveVerifierConfig,
  toVerificationJson,
  verifierPermission,
  verifierSettingsFromConfig,
  verifyFindings,
  type AuditVerifySettings,
  type VerificationReport,
  type VerifierConfig,
  type VerifierIdentity,
  type VerifierRunner,
} from "@/nocowboy/audit/verify/verifier"
import {
  assertBlockingCoverage,
  buildPrecisionReport,
  renderPrecisionText,
  scanCleanCorpus,
  toPrecisionJson,
} from "@/nocowboy/audit/precision"
import { runSemanticCorpus, runSemanticCorpusCommand } from "@/nocowboy/audit/semantic/corpus"
import { SemanticCorpusTrend, createFileSemanticTrendStore, semanticTrendPath } from "@/nocowboy/audit/semantic/corpus/trend"
import { DEFAULT_QUALITY_TARGETS, parseQualityTargets } from "@/nocowboy/audit/quality-gate"
import {
  createFileQualityBaselineStore,
  createQualityRecord,
  evaluateReleaseQualityGate,
  qualityBaselinePath,
  recordQualityBaseline,
  renderReleaseQualityGate,
  toReleaseQualityGateJson,
} from "@/nocowboy/audit/quality-gate"
import { measureStackCorpus } from "@/nocowboy/audit/quality-gate/stack-corpus"
import { createFileHistoryStore } from "@/nocowboy/audit/metrics/history"
import { buildMetricsReport } from "@/nocowboy/audit/metrics/report"
import { buildReleaseReport, readReleaseVersion } from "@/nocowboy/audit/release-report"
import type { MetricsReport } from "@/nocowboy/audit/metrics/types"
import {
  formatFullAuditReportResult,
  runFullAuditReport,
  writeFullAuditReport,
  type FullAuditReportResult,
} from "@/nocowboy/audit/full-report"
import { resolveReportDate } from "@/nocowboy/audit/markdown"
import { createLivePolicyAgent, loadAuditPolicy } from "@/nocowboy/audit/policy/live"
import { policyCacheIdentity } from "@/nocowboy/audit/policy/models"
import { secretValuesFromEnv } from "@/nocowboy/audit/policy/egress"
import { redactForEgress } from "@/nocowboy/audit/policy/redaction"
import type { AuditPolicy } from "@/nocowboy/audit/policy/types"
import {
  ORCHESTRATOR_DOMAINS,
  formatAuditOrchestratorResult,
  orchestratorSettingsFromConfig,
  runAuditOrchestrator,
  type OrchestratorDomainId,
  type OrchestratorSettings,
} from "@/nocowboy/audit/orchestrator"
import { runDependencyAudit, hasParsingHoles } from "@/nocowboy/audit/deps"
import { renderDepsJson, renderDepsText } from "@/nocowboy/audit/deps/report"

/** Output sink, injectable so tests exercise the same code the CLI runs. */
export interface AuditIO {
  out: (text: string) => void
  err: (text: string) => void
}

const consoleIO: AuditIO = {
  out: (text) => process.stdout.write(text.endsWith("\n") ? text : text + "\n"),
  err: (text) => process.stderr.write(text.endsWith("\n") ? text : text + "\n"),
}

/** Aligned catalog table. Empty registries still print the header. */
export function formatRuleCatalog(rules: readonly AuditRule[]): string {
  const header = ["language", "rule", "version", "detector", "autofix", "blocking", "scope"]
  const rows = rules.map((rule) => [
    rule.language,
    rule.id,
    rule.version,
    rule.detector,
    rule.autofixable ? "yes" : "no",
    rule.blocking ? "yes" : "no",
    rule.scope,
  ])
  const all = [header, ...rows]
  const widths = header.map((_, column) => Math.max(...all.map((row) => row[column].length)))
  return all
    .map((row) => row.map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column]))).join("  "))
    .join("\n")
}

export interface RulesArgs {
  json?: boolean
}

/** `nocowboy audit rules` — print the versioned rule catalog. Always exits 0. */
export function runRules(
  args: RulesArgs = {},
  io: AuditIO = consoleIO,
  registry: AuditRuleRegistry = coreRegistry(),
): number {
  const rules = registry.rules()
  if (args.json) {
    io.out(JSON.stringify({ rules }, null, 2))
    return 0
  }
  io.out(formatRuleCatalog(rules))
  return 0
}

export interface AcceptanceArgs {
  root?: string
  /** `--release`, not `--version`: yargs owns `--version` and would print help instead of running. */
  release?: string
  json?: boolean
}

/**
 * `nocowboy audit acceptance` — the release checklist for the audit program.
 *
 * It is a subcommand, not a new top-level verb: acceptance is an audit-family
 * report (like `scan` and `quality-gate`), while the two verbs the release
 * already owns measure other things — `project-audit` audits the code and
 * `completion-audit` promotes roadmap items. Release acceptance checks the
 * release's own claims, so it lives beside them under `audit`.
 */
export async function runAcceptance(args: AcceptanceArgs = {}, io: AuditIO = consoleIO): Promise<number> {
  const report = await runReleaseAcceptance({
    root: resolveRoot(args.root),
    ...(args.release ? { version: args.release } : {}),
  })
  io.out(args.json ? JSON.stringify(toAcceptanceJson(report), null, 2) : renderAcceptanceReport(report))
  return acceptanceExitCode(report)
}

export interface PrecisionArgs {
  json?: boolean
  /** Run the blocking-coverage gate and exit 1 when it fails (CI mode). */
  gate?: boolean
}

/**
 * `nocowboy audit precision` — build and print the clean-corpus precision
 * report (hits/confirmed/false per rule) from the shipping adapters.
 *
 * The report explains *why* a rule stopped blocking: a rule with a false
 * positive is already downgraded by `runAuditWorkflow`. With `--gate` the
 * command also runs the registration gate and exits 1 when a blocking rule has
 * no passing clean-corpus evidence, which is the CI entrypoint.
 */
export async function runPrecision(
  args: PrecisionArgs = {},
  io: AuditIO = consoleIO,
): Promise<number> {
  const scan = await scanCleanCorpus()
  const report = buildPrecisionReport(scan)
  io.out(args.json ? JSON.stringify(toPrecisionJson(report), null, 2) : renderPrecisionText(report))
  if (args.gate !== true) return 0
  try {
    assertBlockingCoverage(coreRegistry(), scan)
    return 0
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error))
    return 1
  }
}

export interface QualityGateArgs {
  root?: string
  json?: boolean
  /** Block below target or on a regression. Defaults to true; `--no-gate` only informs. */
  gate?: boolean
  /** Threshold overrides JSON; defaults to `.nocowboy/audit-quality.json` when present. */
  targets?: string
  /** Trend artifact path; defaults to `scripts/audit-quality-baseline.json`. */
  baseline?: string
}

/**
 * `nocowboy audit quality-gate` — the release-blocking quality measurement.
 *
 * Runs the deterministic semantic corpus (an injected reference agent, no
 * model) and every implemented StackPack corpus, derives precision/recall/FPSR
 * per domain, per pack and per profile, and compares the result with the stored
 * trend. Exit codes are the gate contract:
 *
 *   0  pass        every measured scope met its target and nothing regressed
 *   1  fail        below target, a regression, or an unproven confirmation
 *   2  incomplete  a required scope has no corpus; nothing was verified for it
 *
 * The release preflight and the packaging script call this same function, so CI
 * and a local run cannot disagree. `--no-gate` reports without recording, and a
 * run the gate rejected is never written as the new comparison bar.
 */
export async function runQualityGate(args: QualityGateArgs = {}, io: AuditIO = consoleIO): Promise<number> {
  const root = resolveRoot(args.root)
  let targets = DEFAULT_QUALITY_TARGETS
  const targetsPath = args.targets
    ? resolvePath(root, args.targets)
    : existsSync(join(root, ".nocowboy", "audit-quality.json"))
      ? join(root, ".nocowboy", "audit-quality.json")
      : undefined
  if (targetsPath) {
    try {
      targets = parseQualityTargets(JSON.parse(readFileSync(targetsPath, "utf-8")))
    } catch (error) {
      io.err(`audit quality-gate: cannot read targets: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
  }
  const report = await runSemanticCorpus()
  const stackCorpus = await measureStackCorpus()
  const store = createFileQualityBaselineStore(
    args.baseline ? resolvePath(root, args.baseline) : qualityBaselinePath(root),
  )
  let history = [] as ReturnType<typeof store.load>
  let baselineError: string | undefined
  try {
    history = store.load()
  } catch (error) {
    baselineError = `stored trend is unreadable: ${error instanceof Error ? error.message : String(error)}`
  }
  const evaluated = evaluateReleaseQualityGate({
    run: report,
    stackCorpus,
    targets,
    history,
    confirmedFindings: report.caseResults.flatMap((result) => result.confirmed),
    ...(baselineError ? { baselineError } : {}),
  })
  let result = evaluated
  if (args.gate !== false) {
    // Only an accepted run becomes the comparison bar. Appending a regressed
    // run would move the bar down to the defect it just reported, so the next
    // identical run would compare against itself and pass — the gate would
    // hold for exactly one run. A rejected run leaves the artifact untouched,
    // and the regression keeps failing until the metrics are fixed.
    const accepted = evaluated.status === "pass"
    try {
      if (accepted) recordQualityBaseline(store, createQualityRecord(evaluated))
      // The semantic-corpus artifact is a run history, not a ratchet: it stays
      // current for callers that read it, whether or not the gate accepted it.
      new SemanticCorpusTrend(createFileSemanticTrendStore(semanticTrendPath(root))).record(report)
      if (accepted) result = { ...evaluated, trend: { ...evaluated.trend, recorded: true } }
    } catch (error) {
      io.err(`audit quality-gate: cannot record the trend: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
  }
  io.out(args.json ? JSON.stringify(toReleaseQualityGateJson(result), null, 2) : renderReleaseQualityGate(result))
  if (args.gate === false) return 0
  if (result.status === "pass") return 0
  return result.status === "fail" ? 1 : 2
}

export interface ReleaseReportArgs {
  root?: string
  version?: string
  date?: string
  baselineRef?: string
  /** Independent verifier attestations JSON file. */
  attestations?: string
  /** 152-FZ legal attestations JSON file (witness/date/reference per control). */
  legalAttestations?: string
  /** UI/UX manual-control attestations JSON file (witness/date/reference per control). */
  uiAttestations?: string
  /** Fail when a confirmed finding has no recorded verdict. */
  requireVerdicts?: boolean
  /** Artifact path; defaults to docs/releases/<version>-audit.md. */
  output?: string
  /** Print the JSON data instead of writing the markdown artifact. */
  json?: boolean
}

/**
 * `nocowboy audit release-report` — the self-application artifact.
 *
 * Runs the project audit on this repository and writes
 * `docs/releases/<version>-audit.md`: findings, confidence sections, baseline
 * shrink/budget, clean-corpus precision and the adversarial verdicts when an
 * attestation file is supplied. The release path invokes exactly this command.
 */
export async function runReleaseReport(
  args: ReleaseReportArgs = {},
  io: AuditIO = consoleIO,
): Promise<number> {
  const root = resolveRoot(args.root)
  let attestations: string | undefined
  if (args.attestations) {
    const path = args.attestations.startsWith("/") ? args.attestations : join(root, args.attestations)
    try {
      attestations = readFileSync(path, "utf-8")
    } catch (error) {
      io.err(`audit release-report: cannot read attestations: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
  }
  let legalAttestations: string | undefined
  if (args.legalAttestations) {
    const path = resolvePath(root, args.legalAttestations)
    try {
      legalAttestations = readFileSync(path, "utf-8")
    } catch (error) {
      io.err(`audit release-report: cannot read legal attestations: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
  }
  let uiAttestations: string | undefined
  if (args.uiAttestations) {
    const path = resolvePath(root, args.uiAttestations)
    try {
      uiAttestations = readFileSync(path, "utf-8")
    } catch (error) {
      io.err(`audit release-report: cannot read UI attestations: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
  }
  let result
  try {
    const version = args.version ?? readReleaseVersion(root)
    result = await buildReleaseReport({
      root,
      version,
      ...(args.date ? { date: args.date } : {}),
      ...(args.baselineRef ? { baselineRef: args.baselineRef } : {}),
      ...(attestations ? { attestations } : {}),
      ...(legalAttestations ? { legalAttestations } : {}),
      ...(uiAttestations ? { uiAttestations } : {}),
      ...(args.requireVerdicts ? { requireVerdicts: true } : {}),
      ...(args.output ? { output: args.output.startsWith("/") ? args.output : join(root, args.output) } : {}),
      write: args.json !== true,
    })
  } catch (error) {
    io.err(`audit release-report: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
  if (args.json) {
    const { markdown: _markdown, ...data } = result
    io.out(JSON.stringify(data, null, 2))
  } else {
    io.out(`audit release-report: wrote ${result.path} (${result.findings} finding(s), ${result.confirmed.length} confirmed)`)
  }
  return 0
}

export interface ProjectReportArgs {
  root?: string
  date?: string
  output?: string
  /** Run the agent pass. Off by default: the scan-only run is deterministic. */
  audit?: boolean
  baselineRef?: string
  attestations?: string
  legalAttestations?: string
  uiAttestations?: string
  puppetmaster?: boolean
  nativeGates?: boolean
}

/**
 * `nocowboy audit project-report` — the publishable project-audit artifact:
 * `docs/audit/<date>-project-audit.md` plus its JSON and SARIF sidecars.
 *
 * Scan-first by default. The agent pass is opt-in (`--audit`) because the
 * published artifact must be reproducible: the same tree, date and baseline
 * reference produce the same bytes. A scan-only run is labelled as such in the
 * report and never claims agent coverage.
 */
export async function runProjectReport(args: ProjectReportArgs = {}, io: AuditIO = consoleIO): Promise<number> {
  const root = resolveRoot(args.root)
  const resolve = (value: string): string => (value.startsWith("/") ? value : join(root, value))
  const read = (label: string, value: string | undefined): { text?: string; code?: number } => {
    if (!value) return {}
    try {
      return { text: readFileSync(resolve(value), "utf-8") }
    } catch (error) {
      io.err(`audit project-report: cannot read ${label}: ${error instanceof Error ? error.message : String(error)}`)
      return { code: 1 }
    }
  }
  const attestations = read("attestations", args.attestations)
  if (attestations.code !== undefined) return attestations.code
  const legal = read("legal attestations", args.legalAttestations)
  if (legal.code !== undefined) return legal.code
  const ui = read("UI attestations", args.uiAttestations)
  if (ui.code !== undefined) return ui.code

  let date: string
  try {
    date = resolveReportDate(root, args.date)
  } catch (error) {
    io.err(`audit project-report: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
  const command = [
    "nocowboy audit project-report",
    `--date ${date}`,
    ...(args.audit === true ? ["--audit"] : []),
    ...(args.nativeGates === false ? ["--no-native-gates"] : []),
    ...(args.output ? [`--output ${args.output}`] : []),
  ].join(" ")

  const result = await runFullAuditReport({
    root,
    audit: args.audit === true,
    date,
    command,
    ...(args.output ? { output: resolve(args.output) } : {}),
    ...(args.baselineRef ? { baselineRef: args.baselineRef } : {}),
    ...(attestations.text ? { attestations: attestations.text } : {}),
    ...(legal.text ? { legalAttestations: legal.text } : {}),
    ...(ui.text ? { uiAttestations: ui.text } : {}),
    ...(args.puppetmaster ? { puppetmaster: true } : {}),
    ...(args.nativeGates === false ? { nativeGates: false } : {}),
  })
  if (result.cancelled) {
    io.err("audit project-report: cancelled — no artifact was written")
    return 2
  }
  if (!result.ok) {
    io.err(`audit project-report: ${result.error ?? "the report could not be generated"}`)
    return 1
  }
  io.out(formatFullAuditReportResult(result))
  if (result.exitCode === 2) return 2
  if (result.exitCode === 1) return 1
  return 0
}

export interface ReportArgs {
  json?: boolean
  /** Findings JSON file; `-` reads stdin. Omitted means an empty finding set. */
  input?: string
  /** Audit-metrics history JSON file; attaches the metrics and their baseline. */
  metrics?: string
  /** Keep only findings for this language or extension (`python`, `py`, `ts`). */
  language?: string
}

async function readText(path: string): Promise<string> {
  if (path === "-") return Bun.stdin.text()
  return readFileSync(path, "utf-8")
}

async function readFindingsInput(input: string | undefined): Promise<string> {
  if (!input) return "[]"
  return readText(input)
}

async function loadFindings(input: string | undefined) {
  return parseFindings(await readFindingsInput(input))
}

function loadMetrics(path: string): MetricsReport {
  return buildMetricsReport(createFileHistoryStore(path).load())
}

/**
 * `nocowboy audit report` — SARIF JSON or the language-grouped text report.
 *
 * `--language py` accepts both a language id and an extension. The report names
 * detected languages with no registered rule instead of hiding them in the
 * unknown bucket.
 */
export async function runReport(
  args: ReportArgs = {},
  io: AuditIO = consoleIO,
  registry: AuditRuleRegistry = coreRegistry(),
): Promise<number> {
  let findings
  try {
    findings = await loadFindings(args.input)
  } catch (error) {
    io.err(`audit: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
  let metrics: MetricsReport | undefined
  if (args.metrics) {
    try {
      metrics = loadMetrics(args.metrics)
    } catch (error) {
      io.err(`audit: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
  }

  const filter = args.language ? canonicalizeLanguage(args.language, registry) : undefined
  if (args.language && filter === "unknown") {
    io.err(`audit: unknown language filter: ${args.language}`)
    return 1
  }
  const full = buildReportCoverage(findings, registry)
  const selected = filter ? full.findings.filter((finding) => finding.language === filter) : full.findings
  const coverage = filter ? buildReportCoverage(selected, registry, full.withoutRules) : full

  if (args.json) {
    const sarif = toSarif(coverage.findings)
    const run = sarif.runs[0]
    if (metrics && run) run.properties = { auditMetrics: metrics }
    io.out(JSON.stringify(sarif, null, 2))
    return 0
  }
  io.out(
    renderConfidenceSections(confidenceSections(coverage.findings), {
      coverage: coverage.coverage,
      withRules: coverage.withRules,
      withoutRules: coverage.withoutRules,
      ...(metrics ? { metrics } : {}),
    }),
  )
  return 0
}

export interface FullArgs {
  root?: string
  language?: string
  baseline?: string
  /** Seen-state file; defaults to `.nocowboy/audit/seen.json`. */
  seen?: string
  /** Accept the current findings as the tracked workflow baseline. */
  updateBaseline?: boolean
  /** Why the growth is accepted; mandatory with `updateBaseline`. */
  reason?: string
  /** Accountable owner for the accepted ids; defaults to `defaults.owner`. */
  owner?: string
  /** ISO expiry for the accepted ids; defaults to `defaults.expires`. */
  expires?: string
  json?: boolean
  /**
   * Run the agent audit. Defaults to true: `audit project-audit` is a code
   * audit, not a scan. `--no-audit` is the debug escape hatch and prints a
   * scan-only run.
   */
  audit?: boolean
  /** Retained alias for `--audit`; the semantic pass is the actual audit. */
  semantic?: boolean
  /** Offline override: verdict file produced out of process. */
  semanticOutput?: string
  /**
   * Write the durable project-audit report (`docs/audit/<date>-project-audit.md`)
   * plus its JSON/SARIF sidecars from this run instead of only printing the
   * workflow text.
   */
  report?: boolean
  /** Deterministic report date (`YYYY-MM-DD`); defaults to the last commit date. */
  date?: string
  /** Report artifact path; defaults to `docs/audit/<date>-project-audit.md`. */
  out?: string
  /** Independent verifier verdicts for the report's adversarial section. */
  attestations?: string
  /** 152-FZ legal attestations JSON file (witness/date/reference per control). */
  legalAttestations?: string
  /** UI/UX manual-control attestations JSON file (witness/date/reference per control). */
  uiAttestations?: string
  /** Opt-in: run the PuppetMaster 4 profile (static + native gates). */
  puppetmaster?: boolean
  /** Orchestrator: run every domain (project and completion) in one budgeted run. */
  all?: boolean
  /** Orchestrator: run only the project audit (LLM allowed, opt-in semantic). */
  project?: boolean
  /** Orchestrator: run only the completion audit (strictly 0 LLM; promotes merged work). */
  completion?: boolean
  /** Orchestrator: domains that may run at once. */
  concurrency?: number
  /** Orchestrator: wall-clock ceiling in milliseconds. */
  maxDurationMs?: number
  /** Orchestrator: token ceiling. */
  maxTokens?: number
  /** Orchestrator: USD ceiling. */
  maxCostUsd?: number
  /** Orchestrator: resume completed domains from the checkpoint (default true). */
  resume?: boolean
}

/**
 * Repository root for a bare `nocowboy audit project-audit` invocation. The CLI is often
 * run from `packages/opencode` (package scripts), so walk up to the first
 * directory that owns `docs/roadmap.json`; fall back to the working directory.
 */
function resolveRoot(value: string | undefined): string {
  if (value && value.trim()) return value
  let current = process.cwd()
  while (true) {
    if (existsSync(join(current, "docs", "roadmap.json"))) return current
    const parent = dirname(current)
    if (parent === current) return process.cwd()
    current = parent
  }
}

function resolvePath(root: string, value: string): string {
  return value.startsWith("/") ? value : join(root, value)
}

function resolveBaseline(root: string, value: string | undefined): string | undefined {
  if (!value || !value.trim()) return undefined
  return resolvePath(root, value)
}

function parseJsonFile(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf-8"))
}

/** Injectable seams for the live semantic pass (tests and embedding). */
export interface FullDeps {
  /** Fake or pre-built transport; production builds the live one from config. */
  semanticTransport?: SemanticTransport
  /** Pre-resolved `audit.semantic`; skips the config load. */
  semanticSettings?: SemanticSettings
  /** Project config loader; defaults to the real config stack. */
  loadSemanticSettings?: (directory: string) => Promise<SemanticSettings | undefined>
  /** Pre-resolved audit model policy; skips the config + catalog load. */
  policy?: AuditPolicy
}

interface ResolvedAuditAgent {
  agent: SemanticAgent
  limits?: { maxSymbols?: number; maxEdges?: number }
  cache: { model: string }
}

/**
 * Build the audit agent shared by `audit project-audit` and `audit diff`.
 *
 * The agent audit is the default for both commands. An offline verdict file
 * stays available for tests and out-of-process runs; otherwise the configured
 * model is resolved and a live agent is built with its timeout/retry/budget
 * settings. The cache model identity is explicit, because an unattributed
 * cached answer must never be replayed.
 */
async function resolveAuditAgent(input: {
  root: string
  args: { semanticOutput?: string }
  deps: FullDeps
}): Promise<ResolvedAuditAgent | { error: string }> {
  if (input.args.semanticOutput) {
    try {
      const output = parseJsonFile(resolvePath(input.root, input.args.semanticOutput))
      return {
        agent: createAttestedSemanticAgent(output),
        cache: { model: "attested:offline" },
      }
    } catch (error) {
      return { error: `audit: cannot read the semantic verdicts: ${error instanceof Error ? error.message : String(error)}` }
    }
  }
  let settings: SemanticSettings | undefined
  try {
    // A test/embedding transport is bound to one model; keep that single-agent
    // path. Production runs the model policy, which owns the per-domain choice.
    if (!input.deps.semanticTransport) {
      const policy = input.deps.policy ?? (await loadAuditPolicy(input.root))
      if (policy.problems.length > 0) {
        return { error: `audit: the audit model policy is invalid: ${policy.problems.join("; ")}` }
      }
      const semantic = policy.settings.semantic
      return {
        agent: createLivePolicyAgent({ directory: input.root, policy }),
        ...(semantic?.max_symbols !== undefined || semantic?.max_edges !== undefined
          ? {
              limits: {
                ...(semantic.max_symbols !== undefined ? { maxSymbols: semantic.max_symbols } : {}),
                ...(semantic.max_edges !== undefined ? { maxEdges: semantic.max_edges } : {}),
              },
            }
          : {}),
        cache: { model: policyCacheIdentity(policy) },
      }
    }
    settings = input.deps.semanticSettings ?? (await (input.deps.loadSemanticSettings ?? loadSemanticSettings)(input.root))
    const resolved = resolveSemanticSettings(settings)
    const agent = createLiveSemanticAgent({
      ...(settings ? { settings } : {}),
      transport:
        input.deps.semanticTransport ??
        createLiveSemanticTransport({ directory: input.root, ...(settings ? { settings } : {}) }),
    })
    return {
      agent,
      ...(resolved.maxSymbols !== undefined || resolved.maxEdges !== undefined
        ? {
            limits: {
              ...(resolved.maxSymbols !== undefined ? { maxSymbols: resolved.maxSymbols } : {}),
              ...(resolved.maxEdges !== undefined ? { maxEdges: resolved.maxEdges } : {}),
            },
          }
        : {}),
      cache: { model: resolved.model ?? `agent:${resolved.agent}` },
    }
  } catch (error) {
    return { error: `audit: cannot start the agent audit: ${error instanceof Error ? error.message : String(error)}` }
  }
}

interface SemanticPass {
  agent: SemanticAgent
  limits?: { maxSymbols?: number; maxEdges?: number }
}

/**
 * Build the semantic pass `--semantic` asks for: either the offline verdict file
 * or the live configured model. Shared by `audit project-audit` and the orchestrator, so
 * both entry points resolve the model the same way.
 */
async function createSemanticPass(
  args: { semantic?: boolean; semanticOutput?: string },
  root: string,
  deps: FullDeps,
): Promise<{ ok: true; pass?: SemanticPass } | { ok: false; error: string }> {
  if (!args.semantic) return { ok: true }
  if (args.semanticOutput) {
    // Offline override: a verdict file written by an out-of-process agent.
    try {
      return { ok: true, pass: { agent: createAttestedSemanticAgent(parseJsonFile(args.semanticOutput)) } }
    } catch (error) {
      return { ok: false, error: `cannot read the semantic verdicts: ${error instanceof Error ? error.message : String(error)}` }
    }
  }
  // Live pass: run the configured model ourselves.
  try {
    const settings: SemanticSettings | undefined =
      deps.semanticSettings ?? (await (deps.loadSemanticSettings ?? loadSemanticSettings)(root))
    const resolved = resolveSemanticSettings(settings)
    const agent = createLiveSemanticAgent({
      ...(settings ? { settings } : {}),
      transport:
        deps.semanticTransport ??
        createLiveSemanticTransport({ directory: root, ...(settings ? { settings } : {}) }),
    })
    const limits =
      resolved.maxSymbols !== undefined || resolved.maxEdges !== undefined
        ? {
            ...(resolved.maxSymbols !== undefined ? { maxSymbols: resolved.maxSymbols } : {}),
            ...(resolved.maxEdges !== undefined ? { maxEdges: resolved.maxEdges } : {}),
          }
        : undefined
    return { ok: true, pass: limits ? { agent, limits } : { agent } }
  } catch (error) {
    return { ok: false, error: `cannot start the semantic pass: ${error instanceof Error ? error.message : String(error)}` }
  }
}

/** `nocowboy audit project-audit` — full-scope run (`full` is a one-release alias), ratcheted against the tracked baseline. */
export async function runFull(args: FullArgs = {}, io: AuditIO = consoleIO, deps: FullDeps = {}): Promise<number> {
  // `--all` / `--project` / `--completion` select the audit orchestrator: one
  // run, one budget, one artifact per domain. Every other flag keeps its
  // historical workflow behaviour, so the existing entry points cannot drift.
  if (args.all || args.project || args.completion) return runOrchestratedAudit(args, io, deps)
  const root = resolveRoot(args.root)
  let legalAttestations: ReturnType<typeof parseLegalAttestationText> | undefined
  if (args.legalAttestations) {
    try {
      legalAttestations = parseLegalAttestationText(readFileSync(resolvePath(root, args.legalAttestations), "utf-8"))
    } catch (error) {
      io.err(`audit: cannot read legal attestations: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
  }
  let uiAttestations: ReturnType<typeof parseUiAttestationText> | undefined
  if (args.uiAttestations) {
    try {
      uiAttestations = parseUiAttestationText(readFileSync(resolvePath(root, args.uiAttestations), "utf-8"))
    } catch (error) {
      io.err(`audit: cannot read UI attestations: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
  }
  const runsLegal = legalAttestations !== undefined || args.report === true || args.out !== undefined
  // A filtered run sees a subset of the tree; rendering the whole-tree
  // baselines against it would misreport every untouched entry as fixed.
  if ((args.report || args.out) && args.language) {
    io.err("audit: --report requires an unfiltered full run (drop --language)")
    return 1
  }
  const runAudit = args.audit !== false
  let agent: SemanticAgent | undefined
  let semanticLimits: { maxSymbols?: number; maxEdges?: number } | undefined
  let semanticCache: { model: string } | undefined
  if (runAudit) {
    const resolved = await resolveAuditAgent({ root, args, deps })
    if ("error" in resolved) {
      io.err(resolved.error)
      return 1
    }
    agent = resolved.agent
    semanticLimits = resolved.limits
    semanticCache = resolved.cache
  }
  let result
  try {
    result = await runAuditWorkflow({
      root,
      mode: "full",
      ...(args.language ? { language: args.language } : {}),
      ...(args.baseline ? { baselinePath: resolveBaseline(root, args.baseline) } : {}),
      ...(args.seen ? { seenPath: resolveBaseline(root, args.seen) } : {}),
      ...(args.updateBaseline ? { updateBaseline: true } : {}),
      ...(args.reason ? { updateReason: args.reason } : {}),
      ...(args.owner ? { updateOwner: args.owner } : {}),
      ...(args.expires ? { updateExpires: args.expires } : {}),
      ...(agent ? { semantic: { agent, ...(semanticLimits ?? {}), ...(semanticCache ? { cache: semanticCache } : {}) } } : {}),
      ...(args.language ? {} : { security: true, ui: true }),
      ...(runsLegal ? { legal: true } : {}),
      ...(args.report || args.out ? { design: true } : {}),
      ...(legalAttestations ? { legalAttestations } : {}),
      ...(uiAttestations ? { uiAttestations } : {}),
      ...(args.puppetmaster ? { puppetmaster: true } : {}),
    })
  } catch (error) {
    if (error instanceof AuditWorkflowError) {
      io.err(`audit: ${error.message}`)
      return 1
    }
    throw error
  }
  let report: FullAuditReportResult | undefined
  if (args.report || args.out) {
    let attestations: string | undefined
    if (args.attestations) {
      try {
        attestations = readFileSync(args.attestations.startsWith("/") ? args.attestations : join(root, args.attestations), "utf-8")
      } catch (error) {
        io.err(`audit: cannot read attestations: ${error instanceof Error ? error.message : String(error)}`)
        return 1
      }
    }
    report = await writeFullAuditReport({
      root,
      workflow: result,
      ...(args.date ? { date: args.date } : {}),
      ...(args.out ? { output: args.out.startsWith("/") ? args.out : join(root, args.out) } : {}),
      ...(attestations ? { attestations } : {}),
      ...(args.puppetmaster ? { puppetmaster: true } : {}),
    })
    if (!report.ok) {
      const reason = report.cancelled ? "cancelled" : (report.error ?? "unknown error")
      io.err(`audit: the project-audit report was not written: ${reason}`)
    }
  }
  const text = args.json
    ? JSON.stringify(
        report ? { ...result, report: (({ markdown: _markdown, ...data }) => data)(report) } : result,
        null,
        2,
      )
    : renderWorkflowText(result) + (report ? `\n\n${formatFullAuditReportResult(report)}` : "")
  io.out(text)
  if (report && !report.ok) return 1
  return result.exitCode
}

export interface ScanArgs {
  root?: string
  /** `full` scans the whole tree; `diff` scans the changed files and their zone. */
  mode?: "full" | "diff"
  changed?: string
  language?: string
  baseline?: string
  seen?: string
  gate?: boolean
  json?: boolean
}

/**
 * `nocowboy audit scan` — the deterministic layer, 0 LLM.
 *
 * This command exists so the deterministic pass has its own name. It never
 * starts an agent and never writes an audit artifact; it is the rule engine,
 * graph, pack, asset and coverage pass that an audit consumes as input.
 */
export async function runScan(args: ScanArgs = {}, io: AuditIO = consoleIO): Promise<number> {
  const root = resolveRoot(args.root)
  const mode = args.mode ?? "full"
  const changed = args.changed
    ? args.changed.split(",").map((value) => value.trim()).filter(Boolean)
    : undefined
  let result
  try {
    result = await runAuditWorkflow({
      root,
      mode,
      ...(changed && mode === "diff" ? { changed } : {}),
      ...(args.language ? { language: args.language } : {}),
      ...(args.baseline ? { baselinePath: resolveBaseline(root, args.baseline) } : {}),
      ...(args.seen ? { seenPath: resolveBaseline(root, args.seen) } : {}),
      ...(mode === "diff" && args.gate ? { failOnUncoveredChanged: true } : {}),
      ...(mode === "full" ? { security: true } : {}),
    })
  } catch (error) {
    if (error instanceof AuditWorkflowError) {
      io.err(`audit scan: ${error.message}`)
      return 1
    }
    throw error
  }
  io.out(
    args.json
      ? JSON.stringify({ layer: "scan", llm: 0, ...result }, null, 2)
      : `scan (0 LLM) — ${mode}\n${renderWorkflowText(result)}`,
  )
  return result.exitCode
}

/** Orchestrator seams (tests and embedding). */
export interface OrchestratedDeps extends FullDeps {
  /** Pre-resolved `audit.orchestrator`; skips the config load. */
  orchestratorSettings?: OrchestratorSettings
  /** Project config loader; defaults to the real config stack. */
  loadOrchestratorSettings?: (directory: string) => Promise<OrchestratorSettings | undefined>
}

/** Domains selected by the flags; `--all` is both, and an explicit list wins. */
function orchestratorDomains(args: FullArgs): OrchestratorDomainId[] {
  const selected: OrchestratorDomainId[] = []
  if (args.all) selected.push(...ORCHESTRATOR_DOMAINS)
  if (args.project) selected.push("project")
  if (args.completion) selected.push("completion")
  return selected.filter((domain, index) => selected.indexOf(domain) === index)
}

/**
 * `nocowboy audit project-audit --all` (and `--project` / `--completion`).
 *
 * One run collects the selected domains under a shared budget. The completion
 * domain is the only one that can promote `merged` to `done`, and it is strictly
 * 0 LLM: asking for it together with an agent pass is refused instead of being
 * silently downgraded.
 */
export async function runOrchestratedAudit(
  args: FullArgs = {},
  io: AuditIO = consoleIO,
  deps: OrchestratedDeps = {},
): Promise<number> {
  const root = resolveRoot(args.root)
  const domains = orchestratorDomains(args)
  if (domains.length === 0) {
    io.err("audit: --all, --project or --completion is required to run the orchestrator")
    return 1
  }
  // The orchestrator owns the whole verdict: baseline growth, a language filter
  // and an ad-hoc artifact path belong to the single-workflow command.
  for (const [flag, set] of [
    ["--update-baseline", args.updateBaseline === true],
    ["--language", Boolean(args.language)],
    ["--report/--out", args.report === true || args.out !== undefined],
    ["--puppetmaster", args.puppetmaster === true],
  ] as const) {
    if (!set) continue
    io.err(`audit: ${flag} is not supported with --all/--project/--completion; run \`audit project-audit\` without them`)
    return 1
  }
  if (args.semantic && !domains.includes("project")) {
    io.err("audit: --semantic needs the project domain; a completion audit never runs a model pass")
    return 1
  }
  if ((args.attestations || args.legalAttestations) && !domains.includes("project")) {
    io.err("audit: --attestations/--legal-attestations need the project domain; the completion artifact is 0 LLM")
    return 1
  }
  // Verifier verdicts and 152-FZ attestations are project-report inputs. Read
  // them here so a missing file fails before any domain starts.
  let attestations: string | undefined
  if (args.attestations) {
    try {
      attestations = readFileSync(args.attestations.startsWith("/") ? args.attestations : join(root, args.attestations), "utf-8")
    } catch (error) {
      io.err(`audit: cannot read attestations: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
  }
  let legalAttestations: string | undefined
  if (args.legalAttestations) {
    try {
      legalAttestations = readFileSync(
        args.legalAttestations.startsWith("/") ? args.legalAttestations : join(root, args.legalAttestations),
        "utf-8",
      )
    } catch (error) {
      io.err(`audit: cannot read legal attestations: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
  }

  let settings: OrchestratorSettings | undefined
  try {
    settings = deps.orchestratorSettings ?? (await (deps.loadOrchestratorSettings ?? loadOrchestratorSettings)(root))
  } catch (error) {
    io.err(`audit: cannot load audit.orchestrator: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }

  // The project domain is the only one that may start a model; the completion
  // domain is 0 LLM by construction, so a completion-only run resolves no agent.
  let agent: { agent: SemanticAgent; limits?: { maxSymbols?: number; maxEdges?: number }; cache: { model: string } } | undefined
  if (domains.includes("project") && args.audit !== false) {
    const resolved = await resolveAuditAgent({ root, args, deps })
    if ("error" in resolved) {
      io.err(resolved.error)
      return 1
    }
    agent = resolved
  }

  const progress = args.json ? io.err : io.out
  let result
  try {
    result = await runAuditOrchestrator(
      {
        root,
        domains,
        ...(args.date ? { date: args.date } : {}),
        ...(args.concurrency !== undefined
          ? { concurrency: args.concurrency }
          : settings?.concurrency !== undefined
            ? { concurrency: settings.concurrency }
            : {}),
        ...(args.maxDurationMs !== undefined
          ? { budget: { maxDurationMs: args.maxDurationMs } }
          : settings?.max_duration_ms !== undefined
            ? { budget: { maxDurationMs: settings.max_duration_ms } }
            : {}),
        ...(args.maxTokens !== undefined
          ? { budget: { maxTokens: args.maxTokens } }
          : settings?.max_tokens !== undefined
            ? { budget: { maxTokens: settings.max_tokens } }
            : {}),
        ...(args.maxCostUsd !== undefined
          ? { budget: { maxCostUsd: args.maxCostUsd } }
          : settings?.max_cost_usd !== undefined
            ? { budget: { maxCostUsd: settings.max_cost_usd } }
            : {}),
        ...(args.resume !== undefined ? { resume: args.resume } : settings?.resume !== undefined ? { resume: settings.resume } : {}),
        onProgress: (line: string) => progress(line.endsWith("\n") ? line : `${line}\n`),
      },
      {
        ...(agent ? { semanticAgent: agent.agent, semanticModel: agent.cache.model } : {}),
        ...(agent?.limits ? { semanticLimits: agent.limits } : {}),
        ...(args.audit === false ? { audit: false } : {}),
        ...(attestations ? { attestations } : {}),
        ...(legalAttestations ? { legalAttestations } : {}),
      },
    )
  } catch (error) {
    io.err(`audit: the orchestrator could not start: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
  io.out(args.json ? JSON.stringify(result, null, 2) : formatAuditOrchestratorResult(result))
  return result.exitCode
}

export interface BaselineArgs {
  root?: string
  outputRoot?: string
  graph?: boolean
  workflow?: boolean
  boundary?: boolean
  structure?: boolean
  assets?: boolean
  check?: boolean
  update?: boolean
  prune?: boolean
  /** Why growth is accepted; mandatory with `--update`. */
  reason?: string
  /** Accountable owner for the added ids; defaults to `defaults.owner`. */
  owner?: string
  /** ISO expiry for the added ids; defaults to `defaults.expires`. */
  expires?: string
  /** Compare entry counts with the release budget; informational unless `enforce` is set. */
  releaseCheck?: boolean
  /** Make an over-target budget block; requires --release-check and a version at/after budget.release. */
  enforce?: boolean
  /** Version being released; defaults to packages/opencode/package.json. */
  releaseVersion?: string
  id?: string[]
  json?: boolean
}

function baselineKinds(args: BaselineArgs): AuditBaselineKind[] {
  const kinds: AuditBaselineKind[] = []
  if (args.graph) kinds.push("graph")
  if (args.workflow) kinds.push("workflow")
  if (args.boundary) kinds.push("boundary")
  if (args.structure) kinds.push("structure")
  if (args.assets) kinds.push("assets")
  return kinds
}

/**
 * `nocowboy audit baseline` — the single owner of the graph/workflow/boundary/
 * structure/assets baselines. `--update` is a union; `--prune` is the only removal
 * path; a linked worktree is refused when its scan cannot see ignored sources.
 */
export async function runBaseline(
  args: BaselineArgs = {},
  io: AuditIO = consoleIO,
): Promise<number> {
  const command: BaselineCommandArgs = {
    // Same project-root discovery as `audit project-audit`: a bare invocation from
    // `packages/opencode` (the package script) must scan the whole project.
    root: resolveRoot(args.root),
    ...(args.outputRoot ? { outputRoot: args.outputRoot } : {}),
    kinds: baselineKinds(args),
    ...(args.check ? { check: true } : {}),
    ...(args.update ? { update: true } : {}),
    ...(args.prune ? { prune: true } : {}),
    ...(args.reason ? { reason: args.reason } : {}),
    ...(args.owner ? { owner: args.owner } : {}),
    ...(args.expires ? { expires: args.expires } : {}),
    ...(args.releaseCheck ? { releaseCheck: true } : {}),
    ...(args.enforce ? { enforce: true } : {}),
    ...(args.releaseVersion ? { releaseVersion: args.releaseVersion } : {}),
    ...(args.id && args.id.length > 0 ? { ids: args.id } : {}),
    ...(args.json ? { json: true } : {}),
  }
  return runBaselineCommand(command, io)
}

export interface DiffArgs extends FullArgs {
  /** Comma-separated changed files; omitted reads the git working tree. */
  changed?: string
  /**
   * Merge-gate mode: exit 2 when a changed file could not be examined. Without
   * it the command is informational and a hole is only reported.
   */
  gate?: boolean
}

/**
 * `nocowboy audit diff` — the agent audit over the changed subsystems.
 *
 * Only the affected `domain × stack` cells run; a full matrix is the
 * `project-audit`/release path. `--no-audit` falls back to the deterministic
 * diff scan for debugging, and says so in the output.
 */
export async function runDiff(args: DiffArgs = {}, io: AuditIO = consoleIO, deps: FullDeps = {}): Promise<number> {
  const root = resolveRoot(args.root)
  const changed = args.changed
    ? args.changed.split(",").map((value) => value.trim()).filter(Boolean)
    : undefined
  const runAudit = args.audit !== false
  let agent: SemanticAgent | undefined
  let semanticLimits: { maxSymbols?: number; maxEdges?: number } | undefined
  let semanticCache: { model: string } | undefined
  if (runAudit) {
    const resolved = await resolveAuditAgent({ root, args, deps })
    if ("error" in resolved) {
      io.err(resolved.error)
      return 1
    }
    agent = resolved.agent
    semanticLimits = resolved.limits
    semanticCache = resolved.cache
  }
  let result
  try {
    result = await runAuditWorkflow({
      root,
      mode: "diff",
      ...(changed ? { changed } : {}),
      ...(args.language ? { language: args.language } : {}),
      ...(args.baseline ? { baselinePath: resolveBaseline(root, args.baseline) } : {}),
      ...(args.seen ? { seenPath: resolveBaseline(root, args.seen) } : {}),
      ...(args.gate ? { failOnUncoveredChanged: true } : {}),
      ...(agent ? { semantic: { agent, ...(semanticLimits ?? {}), ...(semanticCache ? { cache: semanticCache } : {}) } } : {}),
    })
  } catch (error) {
    if (error instanceof AuditWorkflowError) {
      io.err(`audit: ${error.message}`)
      return 1
    }
    throw error
  }
  io.out(args.json ? JSON.stringify(result, null, 2) : renderWorkflowText(result))
  return result.exitCode
}

export interface PromoteArgs {
  root?: string
  input?: string
  /** Release tag/folder for the ticket (`1.23.0`). */
  release?: string
  json?: boolean
}

/**
 * `nocowboy audit promote` — turn confirmed findings into backlog tickets.
 * Deduplication is by stable finding id, so re-running is safe.
 */
export async function runPromote(args: PromoteArgs = {}, io: AuditIO = consoleIO): Promise<number> {
  if (!args.input) {
    io.err("audit: promote requires --input <findings.json>")
    return 1
  }
  let findings
  try {
    findings = await loadFindings(args.input)
  } catch (error) {
    io.err(`audit: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
  const result = promoteConfirmedFindings({
    root: resolveRoot(args.root),
    findings,
    ...(args.release ? { version: args.release } : {}),
  })
  io.out(args.json ? JSON.stringify(result, null, 2) : renderPromoteResult(result))
  // The confidence gate: a finding set with no confirmed finding is not work.
  // Refuse with a non-zero exit instead of pretending an empty promotion ran.
  if (result.confirmed === 0) {
    io.err("audit: promote requires confirmed findings; hypothesis findings never become tickets")
    return 1
  }
  return result.warnings.length === 0 ? 0 : 1
}

export interface VerifyArgs {
  json?: boolean
  /** Findings JSON file; `-` reads stdin. */
  input?: string
  /** Manual/automated verdict file produced by the independent verifier. */
  attestations?: string
  /** Detector identity (`<agent>:<provider/model>`) for the live path. */
  detector?: string
  /** Run each finding's repro command through the read-only runner. Defaults to true. */
  repro?: boolean
}

/**
 * Load `audit.orchestrator` from the project config through the same seam as
 * `audit.semantic`/`audit.verify`: the budget and the domain set are project
 * policy, and a broken policy must fail loudly instead of silently running with
 * defaults.
 */
export async function loadOrchestratorSettings(directory: string): Promise<OrchestratorSettings | undefined> {
  return withAuditConfig(directory, (config) => orchestratorSettingsFromConfig(config))
}
/** Who verified: the attestation wins, then `audit.verify`, then the default. */
export function resolveVerifierIdentity(input: {
  settings?: AuditVerifySettings
  attested?: { agent?: string; model?: string }
}): { agent: string; model?: string } {
  const agent = input.attested?.agent?.trim() || input.settings?.agent?.trim() || DEFAULT_VERIFIER_AGENT
  const model = input.attested?.model?.trim() || input.settings?.model?.trim() || undefined
  return { agent, ...(model ? { model } : {}) }
}

export interface VerifyDeps {
  /** Pre-resolved verifier config; skips config/agent loading. */
  config?: VerifierConfig
  /** `audit.verify` settings; when omitted they are loaded from the project config. */
  settings?: AuditVerifySettings
  /** Injectable project config loader (tests and embedding). */
  loadSettings?: (directory: string) => Promise<AuditVerifySettings | undefined>
  /** Injectable `audit.semantic` loader used for the detector identity fallback. */
  loadSemanticSettings?: (directory: string) => Promise<SemanticSettings | undefined>
  /** Detector identity; overrides the findings envelope and `audit.semantic`. */
  detector?: VerifierIdentity
  /** Injectable live verifier transport (tests never reach a provider). */
  transport?: VerifierTransport
  /** Injectable live verifier runner; overrides the transport. */
  runner?: VerifierRunner
  /** Pre-resolved audit model policy; skips the config + catalog load. */
  policy?: AuditPolicy
  /** Injectable repro runner; defaults to the guarded git-snapshot runner. */
  repro?: ReturnType<typeof createReproRunner>
  cwd?: string
}

/** The semantic pass is the only hypothesis detector; this is its identity. */
const SEMANTIC_DETECTOR_AGENT = "audit-semantic"

function emptyVerificationReport(): VerificationReport {
  return {
    confirmed: [],
    rejected: [],
    unverified: [],
    precision: null,
    totals: { findings: 0, confirmed: 0, rejected: 0, unverified: 0 },
  }
}

/**
 * `nocowboy audit verify` — apply independent verdicts to findings.
 *
 * Two paths share one engine:
 *
 *   - `--attestations <file>` merges verdicts produced elsewhere (manual or
 *     offline runs). The file must declare the detector identity.
 *   - without `--attestations` the live verifier runs a separate agent/model
 *     over each finding, runs the guarded repro, and decides. The detector
 *     identity comes from `deps.detector`, `--detector`, the findings envelope,
 *     or `audit.semantic.model`; without it the command refuses to guess, since
 *     independence cannot be proven.
 *
 * `audit.verify` is read from the project config: `agent` selects the read-only
 * verifier, `model` the verifier model, `allow_repro` gates repro execution,
 * `repro_timeout_ms` bounds every repro, and `timeout_ms`/`retries` bound the
 * live verifier call.
 */
export async function runVerify(args: VerifyArgs = {}, io: AuditIO = consoleIO, deps: VerifyDeps = {}): Promise<number> {
  let findings
  let attestationFile
  let payloadDetector: VerifierIdentity | undefined
  try {
    if (args.attestations) {
      findings = await loadFindings(args.input)
      attestationFile = parseAttestationFile(await readText(args.attestations))
    } else {
      const payload = parseFindingsPayload(await readFindingsInput(args.input))
      findings = payload.findings
      payloadDetector = payload.detector
    }
  } catch (error) {
    io.err(`audit: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }

  // An empty live payload is a valid no-op: there is nothing to verify, so no
  // detector identity is required. The attestation path keeps its old contract
  // and still validates the file's detector identity below.
  if (!attestationFile && findings.length === 0) {
    const report = emptyVerificationReport()
    io.out(args.json ? JSON.stringify(toVerificationJson(report), null, 2) : renderVerificationText(report))
    return 0
  }

  const cwd = deps.cwd ?? process.cwd()

  let detector: VerifierIdentity | undefined
  if (attestationFile) {
    detector = attestationFile.detector
    if (!detector) {
      io.err("audit: the attestation file must declare the detector identity")
      return 1
    }
  } else {
    detector = deps.detector ?? payloadDetector
    if (!detector && args.detector) {
      try {
        detector = parseDetectorIdentity(args.detector)
      } catch (error) {
        io.err(`audit: ${error instanceof Error ? error.message : String(error)}`)
        return 1
      }
    }
    if (!detector) {
      try {
        const semantic = await (deps.loadSemanticSettings ?? loadSemanticSettings)(cwd)
        if (semantic?.model) detector = { agent: SEMANTIC_DETECTOR_AGENT, model: semantic.model }
      } catch (error) {
        io.err(`audit: cannot load the semantic detector configuration: ${error instanceof Error ? error.message : String(error)}`)
        return 1
      }
    }
    if (!detector) {
      io.err(
        'audit: verify without --attestations needs the detector identity; pass --detector <agent>:<provider/model>, declare "detector" in the findings file, or set audit.semantic.model',
      )
      return 1
    }
  }

  let settings = deps.settings
  if (!deps.config && !settings) {
    try {
      settings = await (deps.loadSettings ?? loadVerifierSettings)(cwd)
    } catch (error) {
      io.err(`audit: cannot load the verifier configuration: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
  }

  let config: VerifierConfig
  let allowRepro: boolean
  try {
    // The contract always allows the verifier to run a repro; `allow_repro`
    // separately gates whether the CLI actually executes one. Passing `false`
    // here would fail the independence contract instead of disabling repro.
    const base: AuditVerifySettings = {
      ...(settings?.permissions ? { permissions: settings.permissions } : {}),
      allow_repro: true,
      repro_timeout_ms: settings?.repro_timeout_ms ?? DEFAULT_REPRO_TIMEOUT_MS,
      ...(settings?.timeout_ms !== undefined ? { timeout_ms: settings.timeout_ms } : {}),
      ...(settings?.retries !== undefined ? { retries: settings.retries } : {}),
    }
    let agentName: string
    let model: string | undefined
    if (attestationFile) {
      // The attestation wins over `audit.verify`; the descriptor then carries
      // the same agent so a ruleset can never be attached to another name.
      const identity = resolveVerifierIdentity({ settings, attested: attestationFile.verifier })
      agentName = identity.agent
      model = identity.model
    } else {
      agentName = settings?.agent?.trim() || DEFAULT_VERIFIER_AGENT
      model = settings?.model?.trim() || DEFAULT_VERIFIER_MODEL
    }
    const descriptorModel = model ?? DEFAULT_VERIFIER_MODEL
    config =
      deps.config ??
      resolveVerifierConfig({
        settings: { ...base, agent: agentName, model: descriptorModel },
        agent: { name: agentName, model: descriptorModel, permission: verifierPermission() },
        detector,
      })
    allowRepro = deps.config ? deps.config.allowRepro : (settings?.allow_repro ?? true)
  } catch (error) {
    io.err(`audit: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }

  const repro =
    args.repro === false || !allowRepro
      ? undefined
      : (deps.repro ?? createReproRunner({ snapshot: gitTreeFingerprint, defaultTimeoutMs: config.reproTimeoutMs }))

  // The live path enforces the audit model policy: a policy that cannot name an
  // independent verifier (same model/vendor as a detector, or a denied egress
  // target) refuses the run instead of recording a non-independent verdict.
  if (attestationFile === undefined && !deps.runner && !deps.transport) {
    let policy: AuditPolicy
    try {
      policy = deps.policy ?? (await loadAuditPolicy(cwd))
    } catch (error) {
      io.err(`audit: cannot load the audit model policy: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
    if (policy.problems.length > 0) {
      io.err(`audit: the audit model policy is invalid: ${policy.problems.join("; ")}`)
      return 1
    }
    if (policy.verifier.status !== "ok") {
      io.err(`audit: ${policy.verifier.reason ?? "the audit model policy has no independent verifier"}`)
      return 1
    }
  }

  const secrets = secretValuesFromEnv(process.env)
  const runner =
    attestationFile !== undefined
      ? createAttestationRunner(attestationFile.attestations)
      : (deps.runner ??
        createLiveVerifierRunner({
          config,
          transport:
            deps.transport ??
            createLiveVerifierTransport({
              directory: cwd,
              agent: config.verifier.agent,
              model: config.verifier.model,
              // The verifier prompt is a model boundary too: a secret in the
              // finding/repro text is removed before the provider sees it.
              redact: (text) => redactForEgress(text, secrets).text,
            }),
        }))

  const report = await verifyFindings({ findings, config, runner, repro, cwd })
  io.out(args.json ? JSON.stringify(toVerificationJson(report), null, 2) : renderVerificationText(report))
  return 0
}

/** `nocowboy audit deps` — offline supply-chain audit (online lookup is opt-in). */
export interface DepsArgs {
  root?: string
  json?: boolean
  online?: boolean
  sbom?: string
  baseline?: string
}

export async function runDeps(args: DepsArgs = {}, io: AuditIO = consoleIO): Promise<number> {
  const root = resolveRoot(args.root)
  let report
  try {
    report = await runDependencyAudit({
      root,
      baselinePath: args.baseline ? resolvePath(root, args.baseline) : null,
      ...(args.online ? { online: { enabled: true } } : {}),
      ...(args.sbom ? { sbomPath: resolvePath(root, args.sbom), writeSbom: true } : {}),
    })
  } catch (error) {
    io.err(`audit deps: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  io.out(args.json ? renderDepsJson(report) : renderDepsText(report))
  if (report.baseline && !report.baseline.ok) return 1
  if (hasParsingHoles(report)) return 2
  return 0
}

/** Canonical description shared by the top-level and `audit` subgroup project-audit commands. */
export const PROJECT_AUDIT_DESCRIBE =
  "project audit: agent pass + scan over the whole tree (use the scan command for 0 LLM); `full` is a one-release alias"

/** Arguments of the project audit command (shared by both CLI surfaces). */
export type ProjectAuditArgs = {
  root?: string
  language?: string
  baseline?: string
  seen?: string
  updateBaseline: boolean
  reason?: string
  owner?: string
  expires?: string
  json: boolean
  audit: boolean
  semantic: boolean
  semanticOutput?: string
  report: boolean
  out?: string
  date?: string
  attestations?: string
  legalAttestations?: string
  uiAttestations?: string
  puppetmaster?: boolean
  all?: boolean
  project?: boolean
  completion?: boolean
  concurrency?: number
  maxDurationMs?: number
  maxTokens?: number
  maxCostUsd?: number
  resume?: boolean
}

/** Options of the project audit command, shared by `project-audit` and `audit project-audit`. */
export function projectAuditBuilder(y: Argv) {
  return y
    .option("root", { type: "string", describe: "project root; defaults to the current directory" })
    .option("language", { type: "string", describe: "limit the run to one language or extension" })
    .option("baseline", { type: "string", describe: "baseline file; defaults to scripts/audit-baseline.json" })
    .option("seen", { type: "string", describe: "seen-state file; defaults to .nocowboy/audit/seen.json" })
    .option("update-baseline", {
      type: "boolean",
      default: false,
      describe: "accept the current findings into the workflow baseline (requires --reason)",
    })
    .option("reason", {
      type: "string",
      describe: "why the baseline growth is accepted; mandatory with --update-baseline",
    })
    .option("owner", {
      type: "string",
      describe: "accountable owner for the accepted ids; defaults to the notes store owner",
    })
    .option("expires", {
      type: "string",
      describe: "ISO expiry (YYYY-MM-DD) for the accepted ids; defaults to the notes store expiry",
    })
    .option("json", { type: "boolean", default: false, describe: "output the run as JSON" })
    .option("report", {
      type: "boolean",
      default: false,
      describe: "write docs/audit/<date>-project-audit.md from this run",
    })
    .option("out", {
      type: "string",
      describe: "report artifact path; defaults to docs/audit/<date>-project-audit.md",
    })
    .option("date", { type: "string", describe: "deterministic report date (YYYY-MM-DD); defaults to the last commit date" })
    .option("audit", {
      type: "boolean",
      default: true,
      describe: "run the agent audit (default; --no-audit is a scan-only debug run)",
    })
    .option("semantic", {
      type: "boolean",
      default: false,
      describe: "alias for --audit, retained for one release",
    })
    .option("semantic-output", {
      type: "string",
      describe: "offline override: read semantic verdicts from this file instead of running the model",
    })
    .option("attestations", {
      type: "string",
      describe: "independent verifier verdicts JSON file (adversarial section)",
    })
    .option("legal-attestations", {
      type: "string",
      describe: "152-FZ legal attestations JSON file (witness/date/reference per control)",
    })
    .option("ui-attestations", {
      type: "string",
      describe: "UI/UX manual-control attestations JSON file (witness/date/reference per control)",
    })
    .option("puppetmaster", {
      type: "boolean",
      default: false,
      describe: "run the PuppetMaster 4 profile (static + native gates) in the report (opt-in)",
    })
    .option("all", {
      type: "boolean",
      default: false,
      describe: "run every audit domain (project + completion) in one budgeted run",
    })
    .option("project", {
      type: "boolean",
      default: false,
      describe: "orchestrator: run only the project audit (rules + StackPacks + optional semantic/verifier)",
    })
    .option("completion", {
      type: "boolean",
      default: false,
      describe: "orchestrator: run only the completion audit (0 LLM; promotes merged work)",
    })
    .option("concurrency", { type: "number", describe: "orchestrator: domains that may run at once" })
    .option("max-duration-ms", { type: "number", describe: "orchestrator: wall-clock budget in milliseconds" })
    .option("max-tokens", { type: "number", describe: "orchestrator: token budget" })
    .option("max-cost-usd", { type: "number", describe: "orchestrator: USD budget" })
    .option("resume", {
      type: "boolean",
      describe: "orchestrator: resume completed domains from the checkpoint (default true)",
    })
}

/** One project audit run, shared by `project-audit` and `audit project-audit`. */
export async function runProjectAudit(args: ProjectAuditArgs): Promise<number> {
  return runFull({
    root: args.root,
    language: args.language,
    baseline: args.baseline,
    seen: args.seen,
    updateBaseline: args.updateBaseline,
    reason: args.reason,
    owner: args.owner,
    expires: args.expires,
    json: args.json,
    audit: args.audit,
    semantic: args.semantic,
    semanticOutput: args.semanticOutput,
    report: args.report,
    out: args.out,
    date: args.date,
    attestations: args.attestations,
    legalAttestations: args.legalAttestations,
    uiAttestations: args.uiAttestations,
    puppetmaster: args.puppetmaster,
    all: args.all,
    project: args.project,
    completion: args.completion,
    concurrency: args.concurrency,
    maxDurationMs: args.maxDurationMs,
    maxTokens: args.maxTokens,
    maxCostUsd: args.maxCostUsd,
    resume: args.resume,
  })
}

export const AuditCommand = cmd({
  command: "audit",
  describe: "audit the codebase: rule catalog and findings report",
  builder: (yargs: Argv) =>
    yargs
      .command({
        command: "rules",
        describe: "print the versioned audit rule catalog",
        builder: (y: Argv) =>
          y.option("json", {
            type: "boolean",
            default: false,
            describe: "output the catalog as JSON",
          }),
        handler: async (args: { json: boolean }) => {
          const code = runRules({ json: args.json })
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "precision",
        describe: "run the clean corpus and print per-rule precision (hits/confirmed/false)",
        builder: (y: Argv) =>
          y
            .option("json", {
              type: "boolean",
              default: false,
              describe: "output the precision report as JSON",
            })
            .option("gate", {
              type: "boolean",
              default: false,
              describe: "fail (exit 1) when a blocking rule lacks passing clean-corpus evidence",
            }),
        handler: async (args: { json: boolean; gate: boolean }) => {
          const code = await runPrecision({ json: args.json, gate: args.gate })
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "semantic-corpus",
        describe: "run the semantic corpus and print FPSR/DER/ADR with the promotion verdict",
        builder: (y: Argv) =>
          y
            .option("root", { type: "string", describe: "project root; defaults to the current directory" })
            .option("json", { type: "boolean", default: false, describe: "output the metrics as JSON" })
            .option("trend", {
              type: "string",
              describe: "trend artifact path; defaults to .nocowboy/audit/semantic-corpus.json",
            })
            .option("persist", {
              type: "boolean",
              default: true,
              describe: "persist the run to the trend artifact (--no-persist only measures)",
            })
            .option("gate", {
              type: "boolean",
              default: false,
              describe: "fail (exit 1) on a metric regression, a false confirmation or an unchecked case",
            }),
        handler: async (args: { root?: string; json: boolean; trend?: string; persist: boolean; gate: boolean }) => {
          const code = await runSemanticCorpusCommand(
            {
              root: resolveRoot(args.root),
              json: args.json,
              ...(args.trend ? { trend: args.trend } : {}),
              persist: args.persist,
              gate: args.gate,
            },
            consoleIO,
          )
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "quality-gate",
        describe:
          "release quality gate: corpus precision/recall/FPSR per domain, StackPack and profile (0 LLM; exit 2 = unmeasured scope)",
        builder: (y: Argv) =>
          y
            .option("root", { type: "string", describe: "project root; defaults to the current directory" })
            .option("json", { type: "boolean", default: false, describe: "output the gate as JSON" })
            .option("gate", {
              type: "boolean",
              default: true,
              describe: "block (exit 1) below target or on a regression; --no-gate only informs",
            })
            .option("targets", {
              type: "string",
              describe: "threshold overrides JSON; defaults to .nocowboy/audit-quality.json",
            })
            .option("baseline", {
              type: "string",
              describe: "trend artifact path; defaults to scripts/audit-quality-baseline.json",
            }),
        handler: async (args: { root?: string; json: boolean; gate: boolean; targets?: string; baseline?: string }) => {
          const code = await runQualityGate({
            ...(args.root ? { root: args.root } : {}),
            json: args.json,
            gate: args.gate,
            ...(args.targets ? { targets: args.targets } : {}),
            ...(args.baseline ? { baseline: args.baseline } : {}),
          })
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "release-report",
        describe: "run the self-application audit and write docs/releases/<version>-audit.md",
        builder: (y: Argv) =>
          y
            .option("version", {
              type: "string",
              describe: "release version; defaults to packages/opencode/package.json",
            })
            .option("date", {
              type: "string",
              describe: "deterministic generation date (YYYY-MM-DD); defaults to the last commit date",
            })
            .option("baseline-ref", {
              type: "string",
              describe: "git revision whose baselines are the before side of the shrink report",
            })
            .option("attestations", {
              type: "string",
              describe: "independent verifier verdicts JSON file (adversarial section)",
            })
            .option("legal-attestations", {
              type: "string",
              describe: "152-FZ legal attestations JSON file (witness/date/reference per control)",
            })
            .option("ui-attestations", {
              type: "string",
              describe: "UI/UX manual-control attestations JSON file (witness/date/reference per control)",
            })
            .option("require-verdicts", {
              type: "boolean",
              default: false,
              describe: "fail when a confirmed finding has no recorded verdict",
            })
            .option("output", {
              type: "string",
              describe: "artifact path; defaults to docs/releases/<version>-audit.md",
            })
            .option("json", {
              type: "boolean",
              default: false,
              describe: "print the report data as JSON instead of writing the markdown artifact",
            }),
        handler: async (args: {
          version?: string
          date?: string
          baselineRef?: string
          attestations?: string
          legalAttestations?: string
          uiAttestations?: string
          requireVerdicts: boolean
          output?: string
          json: boolean
        }) => {
          const code = await runReleaseReport({
            ...(args.version ? { version: args.version } : {}),
            ...(args.date ? { date: args.date } : {}),
            ...(args.baselineRef ? { baselineRef: args.baselineRef } : {}),
            ...(args.attestations ? { attestations: args.attestations } : {}),
            ...(args.legalAttestations ? { legalAttestations: args.legalAttestations } : {}),
            ...(args.uiAttestations ? { uiAttestations: args.uiAttestations } : {}),
            ...(args.requireVerdicts ? { requireVerdicts: true } : {}),
            ...(args.output ? { output: args.output } : {}),
            json: args.json,
          })
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "project-report",
        describe:
          "write the publishable project audit: docs/audit/<date>-project-audit.md + JSON/SARIF sidecars (deterministic)",
        builder: (y: Argv) =>
          y
            .option("root", { type: "string", describe: "project root; defaults to the current directory" })
            .option("date", {
              type: "string",
              describe: "deterministic generation date (YYYY-MM-DD); defaults to the last commit date",
            })
            .option("output", {
              type: "string",
              describe: "artifact path; defaults to docs/audit/<date>-project-audit.md",
            })
            .option("audit", {
              type: "boolean",
              default: false,
              describe: "run the agent audit too (opt-in; the default scan-only run is deterministic)",
            })
            .option("baseline-ref", {
              type: "string",
              describe: "git revision whose baselines are the before side of the shrink report",
            })
            .option("attestations", {
              type: "string",
              describe: "independent verifier verdicts JSON file (adversarial section)",
            })
            .option("legal-attestations", {
              type: "string",
              describe: "152-FZ legal attestations JSON file (witness/date/reference per control)",
            })
            .option("ui-attestations", {
              type: "string",
              describe: "UI/UX manual-control attestations JSON file (witness/date/reference per control)",
            })
            .option("puppetmaster", {
              type: "boolean",
              default: false,
              describe: "run the PuppetMaster 4 profile (static + native gates) in the report (opt-in)",
            })
            .option("native-gates", {
              type: "boolean",
              default: true,
              describe:
                "run the repository's own native gates inside the NoCowboy profile; --no-native-gates records them unchecked",
            }),
        handler: async (args: ProjectReportArgs) => {
          const code = await runProjectReport(args)
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "report",
        describe: "render audit findings as SARIF 2.1.0 JSON or text",
        builder: (y: Argv) =>
          y
            .option("json", {
              type: "boolean",
              default: false,
              describe: "output SARIF 2.1.0 JSON",
            })
            .option("input", {
              type: "string",
              describe: "findings JSON file to report on; '-' reads stdin",
            })
            .option("metrics", {
              type: "string",
              describe: "audit-metrics history JSON file to attach to the report",
            })
            .option("language", {
              type: "string",
              describe: "keep only findings for this language or extension (python, py, ts)",
            }),
        handler: async (args: { json: boolean; input?: string; metrics?: string; language?: string }) => {
          const code = await runReport({
            json: args.json,
            input: args.input,
            metrics: args.metrics,
            language: args.language,
          })
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "acceptance",
        describe:
          "release acceptance: machine-checked checklist for the audit program (0 accepted, 1 rejected, 2 unchecked evidence)",
        builder: (y: Argv) =>
          y
            .option("root", { type: "string", describe: "project root; defaults to the current directory" })
            .option("release", {
              type: "string",
              describe: "release version to certify; defaults to the newest docs/releases note",
            })
            .option("json", { type: "boolean", default: false, describe: "output the checklist as JSON" }),
        handler: async (args: { root?: string; release?: string; json: boolean }) => {
          const code = await runAcceptance(args)
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "scan",
        describe: "deterministic scan (0 LLM): rules, graph, packs, assets and coverage — not an audit",
        builder: (y: Argv) =>
          y
            .option("root", { type: "string", describe: "project root; defaults to the current directory" })
            .option("diff", { type: "boolean", default: false, describe: "scan the changed files and their one-hop zone" })
            .option("changed", { type: "string", describe: "comma-separated changed files (diff mode)" })
            .option("language", { type: "string", describe: "limit the scan to one language or extension" })
            .option("baseline", { type: "string", describe: "baseline file; defaults to the scripts baseline" })
            .option("seen", { type: "string", describe: "seen-state file; defaults to .nocowboy/audit/seen.json" })
            .option("gate", { type: "boolean", default: false, describe: "diff mode: exit 2 when a changed file could not be examined" })
            .option("json", { type: "boolean", default: false, describe: "output the scan as JSON" }),
        handler: async (args: {
          root?: string
          diff: boolean
          changed?: string
          language?: string
          baseline?: string
          seen?: string
          gate: boolean
          json: boolean
        }) => {
          console.error(
            "deprecated: `audit scan` is a one-release alias of `scan`; removed after v1.27.0",
          )
          const code = await runScan({
            ...(args.root ? { root: args.root } : {}),
            mode: args.diff ? "diff" : "full",
            ...(args.changed ? { changed: args.changed } : {}),
            ...(args.language ? { language: args.language } : {}),
            ...(args.baseline ? { baseline: args.baseline } : {}),
            ...(args.seen ? { seen: args.seen } : {}),
            gate: args.gate,
            json: args.json,
          })
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "project-audit",
        aliases: ["full"],
        describe: PROJECT_AUDIT_DESCRIBE,
        builder: projectAuditBuilder,
        handler: async (args: ProjectAuditArgs) => {
          console.error(
            "deprecated: `audit project-audit` (and `audit full`) is a one-release alias of `project-audit`; removed after v1.27.0",
          )
          const code = await runProjectAudit(args)
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "diff",
        describe: "agent audit of the changed subsystems and their one-hop zone (0 LLM with --no-audit)",
        builder: (y: Argv) =>
          y
            .option("root", { type: "string", describe: "project root; defaults to the current directory" })
            .option("changed", { type: "string", describe: "comma-separated changed files; defaults to git" })
            .option("language", { type: "string", describe: "limit the run to one language or extension" })
            .option("baseline", { type: "string", describe: "baseline file; defaults to scripts/audit-baseline.json" })
            .option("seen", { type: "string", describe: "seen-state file; defaults to .nocowboy/audit/seen.json" })
            .option("gate", {
              type: "boolean",
              default: false,
              describe: "merge gate: exit 2 when a changed file could not be examined",
            })
            .option("audit", {
              type: "boolean",
              default: true,
              describe: "run the agent audit over the changed cells (default; --no-audit is scan-only)",
            })
            .option("json", { type: "boolean", default: false, describe: "output the run as JSON" }),
        handler: async (args: {
          root?: string
          changed?: string
          language?: string
          baseline?: string
          seen?: string
          gate: boolean
          audit: boolean
          json: boolean
        }) => {
          const code = await runDiff({
            root: args.root,
            changed: args.changed,
            language: args.language,
            baseline: args.baseline,
            seen: args.seen,
            gate: args.gate,
            audit: args.audit,
            json: args.json,
          })
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "baseline",
        describe: "check, union-update or prune the tracked audit baselines (trunk only)",
        builder: (y: Argv) =>
          y
            .option("graph", { type: "boolean", default: false, describe: "manage scripts/audit-baseline.json" })
            .option("workflow", {
              type: "boolean",
              default: false,
              describe: "manage scripts/audit-workflow-baseline.json",
            })
            .option("boundary", {
              type: "boolean",
              default: false,
              describe: "manage scripts/audit-boundary-baseline.json",
            })
            .option("structure", {
              type: "boolean",
              default: false,
              describe: "manage scripts/audit-structure-baseline.json",
            })
            .option("assets", {
              type: "boolean",
              default: false,
              describe: "manage scripts/audit-assets-baseline.json",
            })
            .option("check", { type: "boolean", default: false, describe: "compare and exit 1 on a new finding (default)" })
            .option("update", {
              type: "boolean",
              default: false,
              describe: "union-update: add new ids, keep entries for files absent from this tree",
            })
            .option("prune", {
              type: "boolean",
              default: false,
              describe: "remove stale entries; only ids given with --id, or fixed entries whose file exists",
            })
            .option("reason", {
              type: "string",
              describe: "why the baseline growth is accepted; mandatory with --update",
            })
            .option("owner", {
              type: "string",
              describe: "accountable owner for added ids; defaults to the notes store owner",
            })
            .option("expires", {
              type: "string",
              describe: "ISO expiry (YYYY-MM-DD) for added ids; defaults to the notes store expiry",
            })
            .option("release-check", {
              type: "boolean",
              default: false,
              describe: "compare entry counts with the release budget (informational unless --enforce)",
            })
            .option("enforce", {
              type: "boolean",
              default: false,
              describe:
                "make an over-target budget block; requires --release-check and a version at/after budget.release (hotfix lines stay informational)",
            })
            .option("release-version", {
              type: "string",
              describe:
                "version being released; defaults to packages/opencode/package.json (an enforced budget blocks at budget.release and later)",
            })
            .option("id", {
              type: "string",
              array: true,
              describe: "explicit baseline id to prune (repeatable)",
            })
            .option("root", { type: "string", describe: "tree to scan; defaults to the project root" })
            .option("output-root", {
              type: "string",
              describe: "where baseline files are written; defaults to --root",
            })
            .option("json", { type: "boolean", default: false, describe: "output the result as JSON" }),
        handler: async (args: {
          root?: string
          outputRoot?: string
          graph: boolean
          workflow: boolean
          boundary: boolean
          structure: boolean
          assets: boolean
          check: boolean
          update: boolean
          prune: boolean
          reason?: string
          owner?: string
          expires?: string
          releaseCheck: boolean
          enforce: boolean
          releaseVersion?: string
          id?: string[]
          json: boolean
        }) => {
          const code = await runBaseline({
            root: args.root,
            outputRoot: args.outputRoot,
            graph: args.graph,
            workflow: args.workflow,
            boundary: args.boundary,
            structure: args.structure,
            assets: args.assets,
            check: args.check,
            update: args.update,
            prune: args.prune,
            reason: args.reason,
            owner: args.owner,
            expires: args.expires,
            releaseCheck: args.releaseCheck,
            enforce: args.enforce,
            releaseVersion: args.releaseVersion,
            id: args.id,
            json: args.json,
          })
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "deps",
        describe: "audit dependency supply chain: CVEs, licenses, SBOM, typosquatting, pinned images/actions",
        builder: (y: Argv) =>
          y
            .option("root", { type: "string", describe: "project root; defaults to the current directory" })
            .option("json", { type: "boolean", default: false, describe: "output the dependency report as JSON" })
            .option("online", {
              type: "boolean",
              default: false,
              describe: "query the OSV advisory database online (off by default)",
            })
            .option("sbom", { type: "string", describe: "write a CycloneDX JSON SBOM to this path" })
            .option("baseline", { type: "string", describe: "dependency baseline file; reports new findings" }),
        handler: async (args: { root?: string; json: boolean; online: boolean; sbom?: string; baseline?: string }) => {
          const code = await runDeps({
            ...(args.root ? { root: args.root } : {}),
            json: args.json,
            ...(args.online ? { online: true } : {}),
            ...(args.sbom ? { sbom: args.sbom } : {}),
            ...(args.baseline ? { baseline: args.baseline } : {}),
          })
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "promote",
        describe: "create one backlog/roadmap ticket per confirmed finding",
        builder: (y: Argv) =>
          y
            .option("root", { type: "string", describe: "project root; defaults to the current directory" })
            .option("input", { type: "string", describe: "findings JSON file; '-' reads stdin" })
            .option("release", { type: "string", describe: "release tag/folder for the ticket (e.g. 1.23.0)" })
            .option("json", { type: "boolean", default: false, describe: "output the promotion result as JSON" }),
        handler: async (args: { root?: string; input?: string; release?: string; json: boolean }) => {
          const code = await runPromote({
            root: args.root,
            input: args.input,
            release: args.release,
            json: args.json,
          })
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "verify",
        describe: "adversarial verification of findings (LLM): a separate agent/model confirms or rejects each hypothesis",
        builder: (y: Argv) =>
          y
            .option("json", {
              type: "boolean",
              default: false,
              describe: "output the verification report as JSON",
            })
            .option("input", {
              type: "string",
              describe: "findings JSON file to verify; '-' reads stdin",
            })
            .option("attestations", {
              type: "string",
              describe: "independent verifier verdicts JSON file (offline/manual path)",
            })
            .option("detector", {
              type: "string",
              describe: "detector identity for the live path, as <agent>:<provider/model>",
            })
            .option("repro", {
              type: "boolean",
              default: true,
              describe: "run each finding's repro through the guarded read-only runner",
            }),
        handler: async (args: {
          json: boolean
          input?: string
          attestations?: string
          detector?: string
          repro: boolean
        }) => {
          const code = await runVerify({
            json: args.json,
            input: args.input,
            attestations: args.attestations,
            detector: args.detector,
            repro: args.repro,
          })
          if (code !== 0) process.exitCode = code
        },
      })
      .demandCommand(),
  handler: async () => {},
})
