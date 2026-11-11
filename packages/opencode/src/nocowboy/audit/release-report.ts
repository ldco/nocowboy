/**
 * Self-application audit reports.
 *
 * The audit is only credible if it is run on NoCowboy itself and the result is
 * published. This module turns one full audit run into a deterministic markdown
 * artifact with two entry variants:
 *
 *   - `release` — `docs/releases/<version>-audit.md`, the artifact published
 *     with a release (`packaging/publish.sh` calls it);
 *   - `full` — `docs/audit/<date>-audit.md`, the same report available at any
 *     moment, not only at release time.
 *
 * Both variants share one renderer (`renderAuditReport`): a section added for
 * one is present in the other, so the release artifact and the on-demand report
 * cannot drift. The report contains:
 *
 *   - run summary (scope, confirmed/hypothesis, unchecked domains);
 *   - findings by language, by rule and by rule domain;
 *   - findings by confidence and unchecked zones;
 *   - baseline counts, shrink (fixed ids, top rules, age) and the budget verdict
 *     for graph, workflow and boundary;
 *   - clean-corpus precision (hits/confirmed/false per rule);
 *   - adversarial verification verdicts when an attestation file is supplied;
 *   - deterministic cost measures and the latency policy;
 *   - the exact command that reproduces the report.
 *
 * Determinism: the date is an explicit input (`--date`), the last commit date,
 * or `SOURCE_DATE_EPOCH`. The report never reads the clock, excludes measured
 * wall-clock durations, and a second run on the same inputs produces the same
 * bytes. The version is an explicit input or `packages/opencode/package.json`.
 *
 * The full variant also writes JSON and SARIF sidecars next to the markdown, so
 * a dashboard or code-scanning upload does not need to re-run the audit.
 *
 * The baseline reference (`--baseline-ref`) is what makes the shrink section
 * reproducible after the baseline was already pruned: the "before" counts and
 * the fixed ids are read from that git revision, not from the current file.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { renderAuditProof, type AuditProof } from "./sandbox/proof"
import {
  AUDIT_BASELINES,
  compareFindings,
  loadBaseline,
  type AuditBaseline,
  type AuditBaselineKind,
} from "./baseline"
import {
  AUDIT_BASELINE_NOTES_PATH,
  evaluateReleaseBudget,
  loadBaselineNotes,
  type BaselineNotes,
  type ReleaseBudgetResult,
} from "./baseline-notes"
import { buildPrecisionReport, scanCleanCorpus, type PrecisionReport } from "./precision"
import { BOUNDARY_ALLOWLIST_PATH, loadBoundaryAllowlist, scanBoundaryProject } from "./rules/boundary"
import { groupFindingsByLanguage, toSarif } from "./report"
import { renderPolicySection } from "./policy/report"
import type { AuditPolicySummary } from "./policy/report-types"
import { renderCodeQualitySection, type CodeQualityReport } from "./rules/code-quality-report"
import { renderSecuritySection, type SecurityReport } from "./rules/security"
import { runApiAudit, renderApiSection, type ApiAuditResult } from "./contract/api"
import { runDatabaseAudit, renderDatabaseSection, type DatabaseAuditResult } from "./rules/database"
import { runArtifactProfiles } from "./rules/architecture/scan"
import { runDependencyAudit } from "./deps/scan"
import { runMcpAudit, type RunMcpAuditResult } from "../mcp/audit"
import {
  buildDomainLedger,
  buildMarketSummary,
  profileRows,
  readPreviousRun,
  renderMarketSections,
  type MarketDomainId,
  type MarketDomainInput,
  type MarketMcpReport,
  type MarketSummary,
} from "./market-report"
import { renderLegalSection, LEGAL_SECTION_HEADING } from "./legal/report"
import { renderDesignSection } from "./design/report"
import type { DesignResult } from "./design/types"
import { renderUiSection, UI_SECTION_HEADING } from "./ui/report"
import type { UiResult } from "./ui/scanner"
import { parseLegalAttestationText, type LegalResult } from "./legal/scanner"
import { parseUiAttestationText } from "./ui/scanner"
import { renderDepsSection, type DepsAuditReport } from "./deps/report"
import { renderDevopsSection, runDevopsAudit, type DevopsAuditResult } from "./rules/devops"
import { renderPerfSection, runPerfAudit, type PerfAuditResult } from "./perf/index"
import { renderPuppetMasterSection } from "./stacks/profiles/puppetmaster-report"
import { runPuppetMasterAudit } from "./stacks/profiles/puppetmaster"
import type { PuppetMasterAuditResult } from "./stacks/profiles/puppetmaster-types"
import { buildShrinkReport, type ShrinkReport } from "./shrink-report"
import {
  buildSelfAuditGate,
  type ArtifactMeasurement,
  type ReleaseQualityGate,
} from "./quality-gate"
import {
  renderNoCowboySection,
  skippedGateRunner,
  renderNoCowboySummary,
  type NoCowboyProfileResult,
} from "./stacks/profiles/nocowboy"
import { GRAPH_RULE_IDS, type SelfReexportCoverage } from "./rules/graph"
import { runAuditWorkflow, type AuditWorkflowResult } from "./workflow"
import { renderRustGuiSection, renderStackSection } from "./stacks/report"
import type { RustGuiTargetRow } from "./stacks/packs/rust-gui"
import type { StackPackCoverage } from "./stacks/types"
import { dedupeFindings, type AuditFinding } from "./finding"
import {
  classifyVerification,
  createAttestationRunner,
  defaultVerifierConfig,
  parseAttestationFile,
  verifyFindings,
  type VerificationClassification,
  type VerificationReport,
} from "./verify/verifier"
import {
  compareCodepoints,
  defaultGitText,
  markdownCell,
  renderMarkdownDocument,
  renderMarkdownTable,
  resolveReportDate,
  type GitText,
  type MarkdownSection,
} from "./markdown"

export { compareCodepoints, defaultGitText, markdownCell, renderMarkdownDocument, renderMarkdownTable, resolveReportDate } from "./markdown"

const PACKAGE_VERSION_PATH = "packages/opencode/package.json"
const RELEASES_DIR = "docs/releases"
const AUDIT_DIR = "docs/audit"
const KINDS: readonly AuditBaselineKind[] = ["graph", "workflow", "boundary"]

/**
 * Which artifact a report is:
 *   - `release` — the versioned release artifact;
 *   - `full` — the on-demand project audit (agents + scan);
 *   - `completion` — the 0-LLM completion artifact (scan + aggregated review
 *     verdicts, never a new LLM pass).
 */
type AuditReportVariant = "release" | "full" | "completion"

/** The reviewer-verdict aggregate a completion artifact carries. */
export type AuditReportReview = NonNullable<AuditReportData["review"]>

interface AuditReportOptions {
  /** Repository root to audit. */
  root: string
  /** Artifact variant; defaults to `release`. */
  variant?: AuditReportVariant
  /** Aggregated reviewer verdicts for a completion artifact; never starts a review. */
  review?: AuditReportReview
  /** Release version; defaults to `packages/opencode/package.json`. */
  version?: string
  /** Deterministic generation date (`YYYY-MM-DD`); defaults to the last commit date. */
  date?: string
  /**
   * Git revision whose baselines are the "before" side of the shrink section.
   * Omitted means the working-tree baselines (fixed ids are then empty after a
   * prune, which is still honest).
   */
  baselineRef?: string
  /** Independent verifier attestations (adversarial verdicts), as JSON text. */
  attestations?: string
  /** 152-FZ legal attestations as JSON text (array or `{ "attestations": [...] }`). */
  legalAttestations?: string
  /** UI/UX manual-control attestations as JSON text (witness/date/reference per control). */
  uiAttestations?: string
  /**
   * Fail the build instead of only marking a confirmed finding that has no
   * independent verdict. The release path leaves this off and relies on the
   * explicit report section; a release that demands full coverage turns it on.
   */
  requireVerdicts?: boolean
  /** Artifact path; defaults per variant (`docs/releases/...` or `docs/audit/...`). */
  output?: string
  /** Write the artifact; defaults to true. `false` returns the markdown only. */
  write?: boolean
  /**
   * Override the reproduce command in the artifact. The audit-button path
   * writes this report to docs/audit/<date>-audit.md and must name its own
   * entry point instead of the release script.
   */
  command?: string
  /**
   * Write the JSON and SARIF sidecars next to the markdown artifact. Defaults
   * to true for the `full` variant: the on-demand report is the publishable
   * artifact. The release variant keeps its historical single-file behaviour.
   */
  sidecars?: boolean
  /** Pre-computed dependency audit; its section is rendered when supplied. */
  deps?: DepsAuditReport
  /** Pre-computed devops analysis; the full audit runs it by default. */
  devops?: DevopsAuditResult
  /** Pre-computed performance analysis; the full audit runs it by default. */
  performance?: PerfAuditResult
  /** Pre-computed PuppetMaster audit; omitted means the builder runs the static profile. */
  puppetMaster?: PuppetMasterAuditResult
  /** Audit sandbox/trust-boundary proof; its section renders when supplied. */
  sandbox?: AuditProof
  /** Opt-in: run the PM4 profile (static + native gates) and render its section. */
  puppetmaster?: boolean
  nativeGates?: boolean
}

/** Compatibility name for the release-only option set. */
type ReleaseReportOptions = Omit<AuditReportOptions, "variant">

export interface ReleaseReportDeps {
  runWorkflow?: (options: { root: string }) => Promise<AuditWorkflowResult>
  precision?: () => Promise<PrecisionReport>
  /** Test/embedding seam for the PM4 profile; gates run only when `runGates` is true. */
  runPuppetMaster?: (options: { root: string; runGates: boolean }) => Promise<PuppetMasterAuditResult | undefined>
  readText?: (path: string) => string
  gitText?: GitText
  now?: Date
  /**
   * Self-audit quality gate seam. The release artifact always carries the
   * measurement; tests inject a fixture verdict instead of running the corpus.
   */
  qualityGate?: (input: { root: string; confirmedFindings: readonly AuditFinding[] }) => Promise<ReleaseQualityGate>
}

interface DetectorSummary {
  kind: AuditBaselineKind
  before: number
  after: number
  fixed: number
  new: number
  unseen: number
  budget?: ReleaseBudgetResult
  shrink: ShrinkReport
}

interface AdversarialSummary {
  /** `false` when no attestation file was supplied. */
  supplied: boolean
  /** Confirmed findings in this audit run. */
  confirmedFindings: number
  /** Confirmed findings that received a recorded verdict. */
  attested: number
  /** Confirmed findings with no recorded verdict: the release risk. */
  unattested: number
  /** The confirmed findings behind `unattested`, so the report names them. */
  missing: Array<{ id: string; path: string; line: number; ruleId: string }>
  findings: number
  confirmed: number
  rejected: number
  unverified: number
  precision: number | null
  rejectedFindings: Array<{ id: string; path: string; line: number; reason: string }>
  /** confirmed / hypothesis / unchecked, the three outcomes the report must name. */
  classification: VerificationClassification
  note: string
}

/**
 * Deterministic cost measures. Wall-clock durations are deliberately absent:
 * they differ between two runs on the same input and would break the
 * byte-for-byte guarantee.
 */
interface CostSummary {
  /** Source files the run examined. */
  targets: number
  /** Files the graph pass saw, when it ran. */
  graphFiles?: number
  /** Files with a structured AST, when the graph pass ran. */
  structuredFiles?: number
  /** Detector families compared against their baselines. */
  detectorFamilies: number
  /** Current baseline entries compared by the shrink section. */
  baselineEntries: number
  /** Clean-corpus cases evaluated by the precision pass. */
  precisionCases: number
  /** Findings in the report. */
  findings: number
  /** Agent cells that ran; 0 on a scan-only run. */
  agentCells: number
  /** Agent spend in USD; 0 on a scan-only run. */
  agentCostUsd: number
  /** Agent tokens, when the transport could measure them. */
  agentTokens?: number
  /** Cells served from the cache; these spent no tokens. */
  cacheHits: number
}

/** Paths of the machine-readable sidecars of a report. */
interface AuditReportSidecars {
  json: string
  sarif: string
}

/**
 * Deterministic graph summary. `durationMs` is measured wall-clock and is
 * deliberately excluded: it would make two identical runs differ in the JSON
 * sidecar.
 */
interface GraphReportSummary {
  findings: number
  files: number
  structuredFiles: number
  /** Accepted namespace self re-exports; coverage, not a defect. */
  selfReexports: SelfReexportCoverage
}

interface AuditReportData {
  variant: AuditReportVariant
  /** Human layer name; a 0-LLM completion artifact never calls itself an audit. */
  layer: "release" | "project-audit" | "completion-audit"
  version: string
  date: string
  mode: "full"
  baselineRef?: string
  findings: number
  confirmed: AuditFinding[]
  hypothesis: AuditFinding[]
  unchecked: AuditWorkflowResult["sections"]["unchecked"]
  graph?: GraphReportSummary
  detectors: DetectorSummary[]
  /** Code-quality domain section; absent when the workflow did not run it. */
  codeQuality?: CodeQualityReport
  /** Security domain section; absent when the workflow did not run it. */
  security?: SecurityReport
  /** 152-ФЗ legal section; absent when the workflow did not run it. */
  legal?: LegalResult
  /** Design/styles section; absent when the workflow did not run it. */
  design?: DesignResult
  /** UI/UX and accessibility section; absent when the workflow did not run it. */
  ui?: UiResult
  precision: PrecisionReport
  adversarial: AdversarialSummary
  /** Agent audit outcomes; absent on a scan-only completion artifact. */
  agent?: {
    model?: string
    calls?: number
    tokens?: number
    costUsd: number
    elapsedMs: number
    cacheHits: number
    checked: number
    unchecked: number
    findings: number
    byDomain: Array<{ domain: string; findings: number; confirmed: number }>
    /** Model policy identity and per-domain spend, when the agent reported it. */
    policy?: AuditPolicySummary
  }
  /** Requirement coverage: mapped code, scan-only docs/config, unchecked anchors. */
  requirements?: {
    total: number
    mapped: number
    scan: number
    unchecked: number
    rows: Array<{
      id: string
      source: string
      status: string
      subsystems: string[]
      files: string[]
      reason: string
    }>
  }
  /** Routing matrix and which cells actually ran. */
  routing?: {
    cells: number
    checked: number
    unchecked: number
    rows: Array<{ cell: string; files: number; status: "checked" | "unchecked" }>
  }
  /**
   * Recorded reviewer verdicts aggregated by a completion audit. A completion
   * audit never starts a review; it only reads what the run already recorded.
   */
  review?: {
    run: string
    verdicts: number
    approved: number
    rejected: number
    confirmed: number
    escaped: number
    precision: number | null
    belowThreshold: boolean
  }
  cost: CostSummary
  /** The command that reproduces this exact artifact. */
  command: string
  /** Supply-chain dependency audit, when one was supplied by the caller. */
  deps?: DepsAuditReport
  /** Devops domain (tool detection + adapters); absent when the scan did not run. */
  devops?: DevopsAuditResult
  /** Performance domain (budgets, trend, artifact-proven measurements). */
  performance?: PerfAuditResult
  /** PuppetMaster 4 profile; absent for a non-PM4 tree. */
  puppetMaster?: PuppetMasterAuditResult
  /** NoCowboy project profile: the harness's own artifact composition and gates. */
  nocowboy?: NoCowboyProfileResult
  /** Detected StackPacks and the unchecked framework holes. */
  stacks?: readonly StackPackCoverage[]
  /** Rust GUI packaging status per target; absent when no Rust GUI stack was detected. */
  rustGui?: readonly RustGuiTargetRow[]
  /** Audit sandbox and trust-boundary proof, when supplied. */
  sandbox?: AuditProof
  /** Release quality gate measured on this tree (the audit's self-audit). */
  qualityGate?: ReleaseQualityGate
  market?: MarketSummary
  api?: ApiAuditResult
  database?: DatabaseAuditResult
  mcp?: MarketMcpReport
  baselineIds?: string[]
}

interface AuditReportResult extends AuditReportData {
  path: string
  markdown: string
  sidecars?: AuditReportSidecars
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf-8")) as T
}

/** Released version from the package manifest; a missing file is an error. */
export function readReleaseVersion(root: string): string {
  const path = join(root, PACKAGE_VERSION_PATH)
  if (!existsSync(path)) throw new Error(`cannot determine the release version: ${PACKAGE_VERSION_PATH} is missing`)
  const manifest = readJson<{ version?: unknown }>(path)
  const version = typeof manifest.version === "string" ? manifest.version.trim() : ""
  if (version === "") throw new Error(`cannot determine the release version: ${PACKAGE_VERSION_PATH} has no version`)
  return version
}

function baselineAtRef(
  root: string,
  kind: AuditBaselineKind,
  ref: string | undefined,
  git: ReleaseReportDeps["gitText"] = defaultGitText,
): AuditBaseline {
  if (!ref) return loadBaseline(join(root, AUDIT_BASELINES[kind]))
  const text = (git ?? defaultGitText)(["show", `${ref}:${AUDIT_BASELINES[kind]}`], root)
  if (text === undefined) throw new Error(`cannot read ${AUDIT_BASELINES[kind]} at ${ref}`)
  const parsed = JSON.parse(text) as { version?: number; findings?: AuditBaseline["findings"] }
  if (parsed.version !== 1 || !Array.isArray(parsed.findings)) {
    throw new Error(`baseline ${AUDIT_BASELINES[kind]} at ${ref} has an unsupported shape`)
  }
  return { version: 1, findings: [...parsed.findings] }
}

function summarizeDetectors(input: {
  root: string
  current: Partial<Record<AuditBaselineKind, readonly AuditFinding[]>>
  baselineRef?: string
  notes?: BaselineNotes
  now: Date
  git?: ReleaseReportDeps["gitText"]
}): DetectorSummary[] {
  const present = (path: string): boolean => existsSync(join(input.root, path))
  const counts: Partial<Record<AuditBaselineKind, number>> = {}
  const summaries: DetectorSummary[] = []
  for (const kind of KINDS) {
    const before = baselineAtRef(input.root, kind, input.baselineRef, input.git)
    const after = loadBaseline(join(input.root, AUDIT_BASELINES[kind]))
    const comparison = compareFindings(input.current[kind] ?? [], before, { present })
    counts[kind] = after.findings.length
    summaries.push({
      kind,
      before: before.findings.length,
      after: after.findings.length,
      fixed: comparison.fixed.length,
      new: comparison.newFindings.length,
      unseen: comparison.unseen.length,
      shrink: buildShrinkReport({
        kind,
        baseline: before,
        fixedIds: comparison.fixed,
        ...(input.notes ? { notes: input.notes } : {}),
        ...(input.notes?.budget ? { budget: input.notes.budget } : {}),
        now: input.now,
      }),
    })
  }
  if (input.notes?.budget) {
    const budgets = evaluateReleaseBudget(input.notes.budget, counts, KINDS)
    for (const summary of summaries) {
      summary.budget = budgets.find((budget) => budget.kind === summary.kind)
    }
  }
  return summaries
}

/**
 * Adversarial verification: only the findings named in the attestation file are
 * verified, so a release does not need a verdict for every baseline entry.
 *
 * Coverage is reported separately from the verdicts. A confirmed finding with no
 * recorded verdict is a release risk and is named explicitly (`missing`); the
 * section never renders "not run" without also stating how many confirmed
 * findings are unaccounted for.
 */
async function verifyAttested(
  findings: readonly AuditFinding[],
  confirmedFindings: readonly AuditFinding[],
  attestations: string | undefined,
): Promise<AdversarialSummary> {
  const missingList = (attested: ReadonlySet<string>): AdversarialSummary["missing"] =>
    confirmedFindings
      .filter((finding) => !attested.has(finding.id))
      .map((finding) => ({
        id: finding.id,
        path: finding.path,
        line: finding.line,
        ruleId: finding.ruleId,
      }))
  if (!attestations) {
    return {
      supplied: false,
      confirmedFindings: confirmedFindings.length,
      attested: 0,
      unattested: confirmedFindings.length,
      missing: missingList(new Set()),
      findings: 0,
      confirmed: 0,
      rejected: 0,
      unverified: 0,
      precision: null,
      rejectedFindings: [],
      classification: {
        confirmed: [],
        hypothesis: findings.filter((finding) => finding.confidence === "hypothesis").map((finding) => finding.id).sort(),
        unchecked: confirmedFindings.map((finding) => finding.id).sort(),
      },
      note:
        confirmedFindings.length === 0
          ? "not run: no independent verifier attestation was supplied; there are no confirmed findings to verify"
          : `not run: no independent verifier attestation was supplied (pass --attestations <file>); ${confirmedFindings.length} confirmed finding(s) have no independent verdict`,
    }
  }
  const file = parseAttestationFile(attestations)
  if (!file.detector) throw new Error("the attestation file must declare the detector identity")
  const attested = new Set(file.attestations.map((attestation) => attestation.findingId))
  const selected = findings.filter((finding) => attested.has(finding.id))
  const config = defaultVerifierConfig(file.detector)
  const report: VerificationReport = await verifyFindings({
    findings: selected,
    config,
    runner: createAttestationRunner(file.attestations),
  })
  const missing = missingList(attested)
  const attestedConfirmed = confirmedFindings.length - missing.length
  return {
    supplied: true,
    confirmedFindings: confirmedFindings.length,
    attested: attestedConfirmed,
    unattested: missing.length,
    missing,
    findings: report.totals.findings,
    confirmed: report.totals.confirmed,
    rejected: report.totals.rejected,
    unverified: report.totals.unverified,
    precision: report.precision,
    rejectedFindings: report.rejected.map((entry) => ({
      id: entry.finding.id,
      path: entry.finding.path,
      line: entry.finding.line,
      reason: entry.verdict.reason,
    })),
    classification: classifyVerification({ findings, report }),
    note:
      missing.length > 0
        ? `${missing.length} confirmed finding(s) have no independent verdict`
        : report.totals.unverified > 0
          ? `${report.totals.unverified} attested finding(s) could not be decided by the recorded verdicts`
          : "every confirmed finding received a recorded verdict",
  }
}

function ruleRows(findings: readonly AuditFinding[]): Array<{ ruleId: string; count: number; confirmed: number }> {
  const rows = new Map<string, { ruleId: string; count: number; confirmed: number }>()
  for (const finding of findings) {
    const row = rows.get(finding.ruleId) ?? { ruleId: finding.ruleId, count: 0, confirmed: 0 }
    row.count += 1
    if (finding.confidence === "confirmed") row.confirmed += 1
    rows.set(finding.ruleId, row)
  }
  return [...rows.values()].sort((left, right) => right.count - left.count || compareCodepoints(left.ruleId, right.ruleId))
}

/**
 * Domain of a rule: the first path segment of its id. `graph/dead-exports` is
 * the `graph` domain, `language/typescript/ts-throw-literal` is `language`.
 * This groups findings by detector family, which is what a reader wants after
 * the per-language and per-rule views.
 */
function ruleDomain(ruleId: string): string {
  const slash = ruleId.indexOf("/")
  return slash === -1 ? ruleId : ruleId.slice(0, slash)
}

function domainRows(findings: readonly AuditFinding[]): Array<{ domain: string; count: number; confirmed: number }> {
  const rows = new Map<string, { domain: string; count: number; confirmed: number }>()
  for (const finding of findings) {
    const domain = ruleDomain(finding.ruleId)
    const row = rows.get(domain) ?? { domain, count: 0, confirmed: 0 }
    row.count += 1
    if (finding.confidence === "confirmed") row.confirmed += 1
    rows.set(domain, row)
  }
  return [...rows.values()].sort(
    (left, right) => right.count - left.count || compareCodepoints(left.domain, right.domain),
  )
}

function findingLine(finding: AuditFinding): string {
  return `- \`${finding.path}:${finding.line}\` **${finding.ruleId}** — ${markdownCell(finding.message)}`
}

function reportTitle(data: AuditReportData): string {
  return reportTitleFor(data.variant, data.version)
}

/**
 * The one title each artifact kind renders.
 *
 * Exported for the release acceptance: it must prove the project and completion
 * reports are distinguishable documents by calling the renderer's own function,
 * not by restating the string in a second place. The acceptance check fails when
 * the two titles become equal.
 */
export function reportTitleFor(variant: AuditReportVariant, version: string): string {
  if (variant === "release") return `# NoCowboy ${version} — self-application audit`
  if (variant === "completion") return `# NoCowboy ${version} — completion audit report`
  return `# NoCowboy ${version} — project audit report`
}

function layerLabel(data: AuditReportData): string {
  if (data.layer === "completion-audit") return "completion-audit — scan + aggregated review verdicts (0 LLM)"
  if (data.layer === "release") {
    return data.agent
      ? "release audit — scan + agent audit + verification"
      : "release audit — scan only, no agent pass; the agent section says so"
  }
  // The header must not claim an agent pass the artifact does not contain: a
  // scan-only run is exactly that, and the agent section repeats it.
  return data.agent ? "project-audit — agent audit + scan" : "project-audit — scan only (no agent pass)"
}

function renderAgentSection(data: AuditReportData): string[] {
  const lines = ["## Agent audit", ""]
  if (!data.agent) {
    if (data.layer === "completion-audit") {
      lines.push(
        "Not run. This artifact is a 0-LLM `completion-audit`: it verifies the roadmap and aggregates the",
        "`item-review` verdicts already recorded for the run, then runs the deterministic scan. It is not a",
        "code audit and claims no agent coverage. A full code audit is a `project-audit` (`nocowboy audit project-audit`",
        "or the Project audit button).",
        "",
      )
    } else {
      lines.push(
        "Not run. This project-audit artifact contains scan findings only: the agent pass was opted out",
        "(`--no-audit`) or did not run. Do not read it as a code audit; re-run without `--no-audit` to get",
        "agent findings and requirement coverage.",
        "",
      )
    }
    return lines
  }
  const agent = data.agent
  lines.push(`- Model: ${agent.model ? `\`${agent.model}\`` : "not reported by the transport"}`)
  lines.push(`- Cells checked: **${agent.checked}**; unchecked: **${agent.unchecked}**`)
  lines.push(`- Findings: **${agent.findings}**`)
  lines.push(`- Spend: $${agent.costUsd.toFixed(4)}${agent.calls !== undefined ? `, ${agent.calls} call(s)` : ""}${agent.tokens !== undefined ? `, ${agent.tokens} token(s)` : ""}`)
  lines.push(`- Cache hits: ${agent.cacheHits} unchanged cell(s) replayed without a model call`)
  if (agent.byDomain.length > 0) {
    lines.push("")
    lines.push(
      ...renderMarkdownTable(
        ["domain", "findings", "confirmed"],
        agent.byDomain.map((row) => [`\`${row.domain}\``, String(row.findings), String(row.confirmed)]),
        ["left", "right", "right"],
      ),
    )
  }
  if (agent.policy) {
    lines.push("")
    lines.push(...renderPolicySection(agent.policy))
  }
  lines.push("")
  return lines
}

function renderRequirementsSection(data: AuditReportData): string[] {
  if (!data.requirements) return []
  const requirements = data.requirements
  const lines = ["## Requirement coverage", ""]
  lines.push(
    `Requirements: **${requirements.total}** — mapped to audited code **${requirements.mapped}**, scan-only (docs/config) **${requirements.scan}**, unchecked **${requirements.unchecked}**.`,
  )
  lines.push("")
  if (requirements.rows.length === 0) {
    lines.push("No requirement was extracted for this scope.")
    lines.push("")
    return lines
  }
  const rows = requirements.rows.slice(0, 60).map((row) => [
    `\`${row.id}\``,
    row.source,
    row.status,
    row.subsystems.slice(0, 3).join(", ") || "—",
    row.files.slice(0, 3).join(", ") || "—",
  ])
  lines.push(...renderMarkdownTable(["requirement", "source", "status", "subsystems", "files"], rows, ["left", "left", "left", "left", "left"]))
  if (requirements.rows.length > 60) lines.push(`- … ${requirements.rows.length - 60} more requirement(s)`)
  const unchecked = requirements.rows.filter((row) => row.status === "unchecked")
  if (unchecked.length > 0) {
    lines.push("")
    lines.push(`Unchecked requirements (${unchecked.length}) — the run is incomplete:`)
    for (const row of unchecked) lines.push(`- \`${row.id}\` — ${markdownCell(row.reason)}`)
  }
  lines.push("")
  return lines
}

function renderReviewSection(data: AuditReportData): string[] {
  if (!data.review) return []
  const review = data.review
  const lines = ["## Review verdicts (aggregated, no new LLM pass)", ""]
  lines.push(`- Run: \`${review.run}\``)
  lines.push(`- Item-review verdicts: **${review.verdicts}** (approved ${review.approved}, rejected ${review.rejected})`)
  lines.push(`- Adversarial re-reviews confirmed: **${review.confirmed}**; escaped defects: **${review.escaped}**`)
  lines.push(
    `- Reviewer precision: ${review.precision === null ? "n/a (no adversarial re-review recorded)" : `${(review.precision * 100).toFixed(1)}%`}${review.belowThreshold ? " — below threshold" : ""}`,
  )
  lines.push("")
  return lines
}

function renderRoutingSection(data: AuditReportData): string[] {
  if (!data.routing) return []
  const lines = ["## Routing matrix", ""]
  lines.push(
    `Applicable \`domain × stack\` cells: **${data.routing.cells}**; checked **${data.routing.checked}**, unchecked **${data.routing.unchecked}**.`,
  )
  lines.push("")
  for (const row of data.routing.rows.slice(0, 80)) {
    lines.push(`- \`${row.cell}\` — ${row.files} file(s) — ${row.status}`)
  }
  if (data.routing.rows.length > 80) lines.push(`- … ${data.routing.rows.length - 80} more cell(s)`)
  lines.push("")
  return lines
}

function qualityPercent(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`
}

function qualityRows(rows: ReleaseQualityGate["domains"]): string[][] {
  return rows.map((row) => [
    row.target,
    `${row.cases} (${row.cleanCases}c/${row.defectCases}d)`,
    qualityPercent(row.metrics?.precision ?? null),
    qualityPercent(row.metrics?.recall ?? null),
    qualityPercent(row.metrics?.fpsr ?? null),
    row.status === "covered" ? "covered" : "**unchecked**",
  ])
}

/**
 * The audit's own quality measurement. A release artifact that claims "the
 * audit is good" without this section is an opinion; with it, the claim is a
 * measured fact — including the scopes the corpus could not measure.
 */
function renderQualityGateSection(gate: ReleaseQualityGate | undefined): string[] {
  if (!gate) return []
  const lines = ["## Audit quality gate (self-audit)", ""]
  lines.push(`- Status: **${gate.status.toUpperCase()}**`)
  lines.push(
    `- Targets: precision ≥ ${gate.targets.precision}, recall ≥ ${gate.targets.recall}, FPSR ≤ ${gate.targets.fpsr}`,
  )
  lines.push(
    `- Overall: **${gate.overall.cases}** case(s) — precision ${qualityPercent(gate.overall.metrics?.precision ?? null)}, recall ${qualityPercent(gate.overall.metrics?.recall ?? null)}, FPSR ${qualityPercent(gate.overall.metrics?.fpsr ?? null)}`,
  )
  const coveredDomains = gate.domains.filter((row) => row.status === "covered").length
  const coveredPacks = gate.packs.filter((row) => row.status === "covered").length
  const coveredProfiles = gate.profiles.filter((row) => row.status === "covered").length
  lines.push(
    `- Coverage: domains **${coveredDomains}/${gate.domains.length}**, StackPacks **${coveredPacks}/${gate.packs.length}**, profiles **${coveredProfiles}/${gate.profiles.length}**`,
  )
  lines.push(
    `- Evidence invariant: **${gate.evidence.checked}** confirmed finding(s) checked, **${gate.evidence.violations.length}** violation(s)`,
  )
  lines.push(
    `- Trend: previous ${gate.trend.previousId ? `\`${gate.trend.previousId}\`` : "none"}, current \`${gate.trend.currentId}\`; regressions: ${gate.trend.regressions.length + gate.trend.coverageRegressions.length}; scopes without a previous run: ${gate.trend.newScopes.length} (unchecked, not "improved")`,
  )
  lines.push("")
  lines.push("### Domains")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["domain", "cases", "precision", "recall", "FPSR", "status"],
      qualityRows(gate.domains),
      ["left", "right", "right", "right", "right", "left"],
    ),
  )
  lines.push("")
  lines.push("### StackPack corpora")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["pack", "cases", "precision", "recall", "FPSR", "status"],
      qualityRows(gate.packs),
      ["left", "right", "right", "right", "right", "left"],
    ),
  )
  lines.push("")
  lines.push("### Profiles (RISE / PM4 / NoCowboy / mobile / Rust GUI)")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["profile", "cases", "precision", "recall", "FPSR", "status"],
      qualityRows(gate.profiles),
      ["left", "right", "right", "right", "right", "left"],
    ),
  )
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["profile gate", "declared", "run", "failed", "not run"],
      gate.gates.map((row) => [row.profile, String(row.declared), String(row.run), String(row.failed), String(row.notRun)]),
      ["left", "right", "right", "right", "right"],
    ),
  )
  lines.push("")
  lines.push("### Unchecked scopes (no corpus, never a pass)")
  lines.push("")
  if (gate.gaps.length === 0) {
    lines.push("None — every required domain, implemented StackPack and profile has a clean and a defect case.")
  } else {
    for (const gap of gate.gaps) lines.push(`- ${markdownCell(gap)}`)
  }
  if (gate.coverage.unimplementedPacks.length > 0) {
    lines.push("")
    lines.push(
      `Declared but unimplemented stack(s), not measurable by definition: ${gate.coverage.unimplementedPacks.map((id) => `\`${id}\``).join(", ")}.`,
    )
  }
  if (gate.skipped.length > 0) {
    lines.push("")
    lines.push("### Skipped measurements")
    lines.push("")
    for (const entry of gate.skipped) lines.push(`- ${markdownCell(entry)}`)
  }
  lines.push("")
  lines.push("### Release blocking")
  lines.push("")
  if (gate.blocking.length === 0) {
    lines.push("None.")
  } else {
    for (const problem of gate.blocking) lines.push(`- ${markdownCell(problem)}`)
  }
  lines.push("")
  return lines
}

/** Native artifacts the audit run could observe, for the gate's artifact hook. */
function workflowArtifacts(workflow: AuditWorkflowResult): ArtifactMeasurement[] {
  const artifacts: ArtifactMeasurement[] = []
  for (const row of workflow.rustGui ?? []) {
    artifacts.push({
      scope: `rust-gui ${row.target}`,
      measured: row.status === "checked",
      note: row.reason ?? "bundle, installer or signing step present",
    })
  }
  for (const row of workflow.stacks.coverage) {
    if (!row.id.endsWith("-native-build")) continue
    artifacts.push({
      scope: `mobile ${row.id}`,
      measured: row.status === "checked",
      note: row.reason ?? row.status,
    })
  }
  return artifacts
}

type SectionAttempt<T> = { ok: true; value: T } | { ok: false; error: string }

async function attemptSection<T>(run: () => Promise<T> | T): Promise<SectionAttempt<T>> {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function toPosix(value: string): string {
  return value.split("\\").join("/")
}

function trimTrailingSlashes(value: string): string {
  let out = value
  while (out.length > 1 && out.endsWith("/")) out = out.slice(0, -1)
  return out
}

function repoRelative(root: string, target: string): string {
  const base = trimTrailingSlashes(toPosix(root))
  const value = toPosix(target)
  if (value === base) return "."
  if (value.startsWith(`${base}/`)) return value.slice(base.length + 1)
  return value
}

function buildMarketMcpReport(
  root: string,
  attempt: SectionAttempt<RunMcpAuditResult> | undefined,
  profiles: SectionAttempt<ReturnType<typeof runArtifactProfiles>> | undefined,
): MarketMcpReport {
  const profile = profiles?.ok ? profiles.value.profiles.find((entry) => entry.id === "mcp") : undefined
  const tools = profile ? (profileRows([profile])[0] ?? null) : null
  if (!attempt) {
    return { configs: [], skipped: [], servers: [], findings: [], tools, failure: "the MCP declaration audit did not run" }
  }
  if (!attempt.ok) return { configs: [], skipped: [], servers: [], findings: [], tools, failure: attempt.error }
  return {
    configs: attempt.value.files.map((file) => repoRelative(root, file)).sort(),
    skipped: [],
    servers: attempt.value.report.servers.map((server) => ({
      name: server.name,
      source: repoRelative(root, server.source),
      enabled: server.enabled,
      transport: server.transport,
      status: server.status,
      reason: server.reason,
    })),
    findings: attempt.value.report.findings.map((finding) => ({
      source: repoRelative(root, finding.source),
      server: finding.server,
      kind: finding.kind,
      severity: finding.severity,
      reason: finding.reason,
    })),
    tools,
  }
}

interface MarketDomainSources {
  ui?: UiResult
  design?: DesignResult
  security?: SecurityReport
  legal?: LegalResult
  api?: ApiAuditResult
  database?: DatabaseAuditResult
  devops?: DevopsAuditResult
  deps?: DepsAuditReport
  performance?: PerfAuditResult
  codeQuality?: CodeQualityReport
  failures: Partial<Record<MarketDomainId, string>>
}

function confirmedCount(findings: readonly AuditFinding[]): number {
  return findings.filter((finding) => finding.confidence === "confirmed").length
}

function holeCount(entries: ReadonlyArray<{ status: string }>, extra = 0): number {
  return entries.filter((entry) => entry.status === "unchecked" || entry.status === "manual").length + extra
}

function domainInput(
  id: MarketDomainId,
  section: string | undefined,
  row: { files: number | null; findings: number; confirmed: number; holes: number },
  failures: Partial<Record<MarketDomainId, string>>,
): MarketDomainInput {
  if (!section) {
    return {
      id,
      files: null,
      findings: 0,
      confirmed: 0,
      reason: failures[id] ?? "the domain section did not run in this audit variant",
    }
  }
  return { id, section, files: row.files, findings: row.findings, confirmed: row.confirmed, holes: row.holes }
}

function marketDomains(sources: MarketDomainSources): MarketDomainInput[] {
  const { ui, design, security, legal, api, database, devops, deps, performance, codeQuality, failures } = sources
  return [
    domainInput(
      "ui-ux",
      ui ? UI_SECTION_HEADING.slice(3) : undefined,
      {
        files: ui ? ui.stats.files : null,
        findings: ui ? ui.findings.length : 0,
        confirmed: ui ? confirmedCount(ui.findings) : 0,
        holes: ui ? ui.unchecked.length : 0,
      },
      failures,
    ),
    domainInput(
      "design",
      design ? "Design & Styles" : undefined,
      {
        files: design ? design.coverage.files : null,
        findings: design ? design.findings.length : 0,
        confirmed: design ? confirmedCount(design.findings) : 0,
        holes: design ? design.coverage.unchecked.length + design.coverage.uncoveredVisuals.length : 0,
      },
      failures,
    ),
    domainInput(
      "security",
      security ? "Security" : undefined,
      {
        files: null,
        findings: security ? security.findings : 0,
        confirmed: security ? security.confirmed : 0,
        holes: security ? security.unchecked.length : 0,
      },
      failures,
    ),
    domainInput(
      "legal",
      legal ? LEGAL_SECTION_HEADING.slice(3) : undefined,
      {
        files: legal ? legal.stats.files : null,
        findings: legal ? legal.findings.length : 0,
        confirmed: legal ? confirmedCount(legal.findings) : 0,
        holes: legal ? legal.stats.uncheckedControls : 0,
      },
      failures,
    ),
    domainInput(
      "api",
      api ? "API" : undefined,
      {
        files: api ? api.coverage.files : null,
        findings: api ? api.findings.length : 0,
        confirmed: api ? confirmedCount(api.findings) : 0,
        holes: api ? holeCount(api.coverage.entries, api.unsupported.length) : 0,
      },
      failures,
    ),
    domainInput(
      "db",
      database ? "Database" : undefined,
      {
        files: database ? database.coverage.files : null,
        findings: database ? database.findings.length : 0,
        confirmed: database ? confirmedCount(database.findings) : 0,
        holes: database ? holeCount(database.coverage.entries, database.manual.length + database.unsupported.length) : 0,
      },
      failures,
    ),
    domainInput(
      "devops",
      devops ? "DevOps" : undefined,
      {
        files: devops ? devops.coverage.files : null,
        findings: devops ? devops.findings.length : 0,
        confirmed: devops ? confirmedCount(devops.findings) : 0,
        holes: devops ? holeCount(devops.coverage.entries, devops.unsupported.length) : 0,
      },
      failures,
    ),
    domainInput(
      "deps",
      deps ? "Dependency audit (supply chain)" : undefined,
      {
        files: null,
        findings: deps ? deps.findings.length : 0,
        confirmed: deps ? confirmedCount(deps.findings) : 0,
        holes: deps ? deps.unchecked.length : 0,
      },
      failures,
    ),
    domainInput(
      "perf",
      performance ? "Performance" : undefined,
      {
        files: performance ? performance.coverage.files : null,
        findings: performance ? performance.findings.length : 0,
        confirmed: performance ? confirmedCount(performance.findings) : 0,
        holes: performance ? holeCount(performance.coverage.entries, performance.unbudgeted.length + performance.failures.length) : 0,
      },
      failures,
    ),
    domainInput(
      "code-quality",
      codeQuality ? "Code quality" : undefined,
      {
        files: null,
        findings: codeQuality ? codeQuality.findings : 0,
        confirmed: codeQuality ? codeQuality.confirmed : 0,
        holes: codeQuality ? codeQuality.unchecked.length : 0,
      },
      failures,
    ),
  ]
}


/** Pure renderer: the same data always produces the same markdown. */
function renderAuditReport(data: AuditReportData): string {
  const lines: string[] = []
  lines.push(reportTitle(data))
  lines.push("")
  lines.push(`- **Version:** \`${data.version}\``)
  lines.push(`- **Generated:** ${data.date}`)
  lines.push(`- **Layer:** ${layerLabel(data)}`)
  lines.push(`- **Mode:** \`${data.mode}\``)
  lines.push(`- **Report:** \`${data.variant}\``)
  lines.push(`- **Reference baseline:** ${data.baselineRef ? `\`${data.baselineRef}\`` : "working tree"}`)
  lines.push(`- **Reproduce:** \`${data.command}\``)
  lines.push("")
  if (data.market) {
    const baseline = new Set(data.baselineIds ?? [])
    const trend: Record<string, "new" | "known"> = {}
    for (const finding of data.confirmed.concat(data.hypothesis)) {
      trend[finding.id] = baseline.has(finding.id) ? "known" : "new"
    }
    lines.push(
      ...renderMarketSections({
        summary: data.market,
        confirmed: data.confirmed,
        hypothesis: data.hypothesis,
        trend,
        ...(data.agent?.model ? { model: data.agent.model } : {}),
      }),
    )
  }
  lines.push("## Run summary")
  lines.push("")
  const confirmedShare = data.findings === 0 ? 0 : (data.confirmed.length / data.findings) * 100
  lines.push(
    `- Findings: **${data.findings}** (confirmed ${data.confirmed.length}, hypothesis ${data.hypothesis.length}, confirmed share ${confirmedShare.toFixed(1)}%)`,
  )
  lines.push(
    data.market
      ? `- Unchecked domains: **${data.market.counts.domainsUnchecked}** of ${data.market.domains.length}; unchecked zones: **${data.unchecked.length}**`
      : `- Unchecked zones: **${data.unchecked.length}**`,
  )
  if (data.graph) {
    lines.push(
      `- Graph: ${data.graph.files} source file(s), ${data.graph.structuredFiles} with structured AST, ${data.graph.findings} finding(s)`,
    )
    lines.push(
      `- Self re-exports: **${data.graph.selfReexports.statements}** statement(s) in ${data.graph.selfReexports.files.length} file(s) — namespace convention, non-blocking coverage`,
    )
  }
  if (data.nocowboy) lines.push(`- ${renderNoCowboySummary(data.nocowboy)}`)
  if (data.agent) {
    lines.push(`- Agent findings: **${data.agent.findings}**; model: ${data.agent.model ? `\`${data.agent.model}\`` : "not reported"}`)
  }
  lines.push("")
  lines.push(...renderQualityGateSection(data.qualityGate))
  lines.push(...renderAgentSection(data))
  if (data.deps) {
    lines.push(renderDepsSection(data.deps))
    lines.push("")
  }
  if (data.sandbox) {
    lines.push(renderAuditProof(data.sandbox))
    lines.push("")
  }
  lines.push("## Findings by language")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["language", "findings"],
      groupFindingsByLanguage(data.confirmed.concat(data.hypothesis)).map((group) => [
        group.language,
        String(group.findings.length),
      ]),
      ["left", "right"],
    ),
  )
  lines.push("")
  lines.push("## Findings by rule")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["rule", "findings", "confirmed"],
      ruleRows(data.confirmed.concat(data.hypothesis)).map((row) => [
        `\`${row.ruleId}\``,
        String(row.count),
        String(row.confirmed),
      ]),
      ["left", "right", "right"],
    ),
  )
  lines.push("")
  lines.push("## Findings by domain")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["domain", "findings", "confirmed"],
      domainRows(data.confirmed.concat(data.hypothesis)).map((row) => [
        `\`${row.domain}\``,
        String(row.count),
        String(row.confirmed),
      ]),
      ["left", "right", "right"],
    ),
  )
  lines.push("")
  lines.push(...renderCodeQualitySection(data.codeQuality))
  lines.push("")
  lines.push(...renderDevopsSection(data.devops))
  if (data.performance) {
    lines.push("")
    lines.push(...renderPerfSection(data.performance))
  }
  lines.push(...renderNoCowboySection(data.nocowboy))
  if (data.stacks && data.stacks.length > 0) lines.push(...renderStackSection(data.stacks))
  if (data.rustGui && data.rustGui.length > 0) lines.push(...renderRustGuiSection(data.rustGui))
  lines.push(...renderLegalSection(data.legal))
  lines.push(...renderDesignSection(data.design))
  lines.push(...renderUiSection(data.ui))
  lines.push(...renderSecuritySection(data.security))
  if (data.api) {
    lines.push("")
    lines.push(...renderApiSection(data.api))
  }
  if (data.database) {
    lines.push("")
    lines.push(...renderDatabaseSection(data.database))
  }
  if (data.puppetMaster) {
    lines.push(...renderPuppetMasterSection(data.puppetMaster))
  }
  lines.push("")
  lines.push("## Self re-exports (namespace convention)")
  lines.push("")
  const selfReexports = data.graph?.selfReexports ?? { statements: 0, files: [] }
  const unclassifiedSelf = data.hypothesis.filter(
    (finding) =>
      finding.ruleId === GRAPH_RULE_IDS.selfReexports &&
      finding.message.includes("could not be classified"),
  ).length
  if (selfReexports.statements === 0) {
    lines.push(
      "None. A file whose specifier resolves to itself is reported by `graph/self-reexport` as non-blocking coverage, never as an import cycle.",
    )
  } else {
    lines.push(
      `${selfReexports.statements} namespace re-export(s) in ${selfReexports.files.length} file(s). This is the accepted ` +
        "`export * as X from \".\"` convention: it is not an inter-module cycle and cannot block a merge.",
    )
    lines.push("")
    for (const file of selfReexports.files.slice(0, 40)) lines.push(`- \`${file}\``)
    if (selfReexports.files.length > 40) {
      lines.push(`- … ${selfReexports.files.length - 40} more`)
    }
  }
  if (unclassifiedSelf > 0) {
    lines.push("")
    lines.push(
      `${unclassifiedSelf} further self reference(s) could not be classified as a re-export or an import and are coverage only.`,
    )
  }
  lines.push("")
  lines.push("## Confirmed findings")
  lines.push("")
  if (data.confirmed.length === 0) {
    lines.push("None.")
  } else {
    for (const finding of data.confirmed.slice(0, 60)) lines.push(findingLine(finding))
    if (data.confirmed.length > 60) lines.push(`- … ${data.confirmed.length - 60} more confirmed finding(s)`)
  }
  lines.push("")
  lines.push("## Hypothesis findings")
  lines.push("")
  if (data.hypothesis.length === 0) {
    lines.push("None.")
  } else {
    lines.push(`${data.hypothesis.length} finding(s) need evidence before they can gate a merge. Top rules:`)
    lines.push("")
    for (const row of ruleRows(data.hypothesis).slice(0, 15)) {
      lines.push(`- \`${row.ruleId}\`: ${row.count}`)
    }
  }
  lines.push("")
  lines.push("## Unchecked zones")
  lines.push("")
  lines.push(`Unchecked zones: **${data.unchecked.length}**`)
  if (data.unchecked.length === 0) {
    lines.push("None — every detected language had a rule or a semantic pass.")
  } else {
    for (const zone of data.unchecked) lines.push(`- ${zone.subsystem} (${zone.language}): ${zone.reason}`)
  }
  lines.push("")
  lines.push(...renderRequirementsSection(data))
  lines.push(...renderRoutingSection(data))
  lines.push(...renderReviewSection(data))
  lines.push("## Baseline and shrink")
  lines.push("")
  lines.push(
    ...renderMarkdownTable(
      ["detector", "before", "after", "fixed", "new", "unseen", "budget"],
      data.detectors.map((detector) => {
        const budget = detector.budget
          ? `${detector.budget.current} / ${detector.budget.target} ${detector.budget.ok ? "OK" : `OVER by ${detector.budget.excess}`}`
          : "no budget"
        return [
          `\`${detector.kind}\``,
          String(detector.before),
          String(detector.after),
          String(detector.fixed),
          String(detector.new),
          String(detector.unseen),
          budget,
        ]
      }),
      ["left", "right", "right", "right", "right", "right", "left"],
    ),
  )
  lines.push("")
  for (const detector of data.detectors) {
    const shrink = detector.shrink
    lines.push(`### ${detector.kind}`)
    lines.push("")
    lines.push(
      `- Entries: ${shrink.entries}; fixed since the reference: ${shrink.fixed.length}; notes annotated: ${shrink.annotated ? "yes" : "no"}`,
    )
    lines.push(
      `- Age: median ${shrink.ages.medianDays === undefined ? "?" : `${shrink.ages.medianDays}d`}, unknown ${shrink.ages.unknown}`,
    )
    if (shrink.topRules.length > 0) {
      lines.push(`- Top rules:`)
      for (const row of shrink.topRules) lines.push(`  - \`${row.ruleId}\`: ${row.count} — ${row.action}`)
    }
    if (shrink.fixed.length > 0) {
      lines.push(`- Fixed ids (first 40):`)
      for (const entry of shrink.fixed.slice(0, 40)) {
        lines.push(`  - \`${entry.id}\` \`${entry.ruleId}\` ${entry.path}`)
      }
      if (shrink.fixed.length > 40) lines.push(`  - … ${shrink.fixed.length - 40} more`)
    }
    lines.push("")
  }
  lines.push("## Precision (clean corpus)")
  lines.push("")
  lines.push(
    `Corpus: ${data.precision.cases} case(s) — ${data.precision.confirmed} confirmed, ${data.precision.false} false; result: ${data.precision.ok ? "OK" : "FAIL"}`,
  )
  lines.push("")
  // One row per rule: the precision pass keys by (language, ruleId), so the
  // same rule can appear twice for two corpus languages. Merge it for the
  // public table instead of printing duplicate rows.
  const precisionRows = new Map<string, { ruleId: string; hits: number; confirmed: number; false: number; posture: string; downgraded: boolean }>()
  for (const rule of data.precision.rules) {
    const row = precisionRows.get(rule.ruleId)
    if (row) {
      row.hits += rule.hits
      row.confirmed += rule.confirmed
      row.false += rule.false
      row.downgraded ||= rule.downgraded
    } else {
      precisionRows.set(rule.ruleId, {
        ruleId: rule.ruleId,
        hits: rule.hits,
        confirmed: rule.confirmed,
        false: rule.false,
        posture: rule.posture,
        downgraded: rule.downgraded,
      })
    }
  }
  const precisionTableRows = [...precisionRows.values()]
    .sort((left, right) => compareCodepoints(left.ruleId, right.ruleId))
    .map((rule) => {
      const fpRate = rule.hits === 0 ? 0 : rule.false / rule.hits
      return [
        `\`${rule.ruleId}\``,
        String(rule.hits),
        String(rule.confirmed),
        String(rule.false),
        `${(fpRate * 100).toFixed(1)}%`,
        rule.downgraded ? "hypothesis (downgraded)" : rule.posture,
      ]
    })
  lines.push(
    ...renderMarkdownTable(
      ["rule", "hits", "confirmed", "false", "FP rate", "posture"],
      precisionTableRows,
      ["left", "right", "right", "right", "right", "left"],
    ),
  )
  lines.push("")
  lines.push("## Adversarial verification")
  lines.push("")
  const adversarial = data.adversarial
  // Coverage is always stated: a confirmed finding with no independent verdict
  // is a release risk, and "not run" alone would hide how large the gap is.
  lines.push(`- Confirmed findings: ${adversarial.confirmedFindings}`)
  lines.push(`- Confirmed findings with a verdict: ${adversarial.attested}`)
  lines.push(`- Confirmed findings without a verdict: ${adversarial.unattested}`)
  lines.push(
    `- Classification: confirmed **${adversarial.classification.confirmed.length}**, hypothesis **${adversarial.classification.hypothesis.length}**, unchecked **${adversarial.classification.unchecked.length}**`,
  )
  if (adversarial.supplied) {
    lines.push(
      `- Attested findings: ${adversarial.findings} (confirmed ${adversarial.confirmed}, rejected ${adversarial.rejected}, unverified ${adversarial.unverified})`,
    )
    lines.push(`- Precision: ${adversarial.precision === null ? "n/a (no decided findings)" : adversarial.precision.toFixed(2)}`)
    lines.push(`- ${adversarial.note}`)
    for (const rejected of adversarial.rejectedFindings) {
      lines.push(`- Rejected \`${rejected.id}\` ${rejected.path}:${rejected.line} — ${markdownCell(rejected.reason)}`)
    }
  } else {
    lines.push(`- ${adversarial.note}`)
  }
  if (adversarial.missing.length > 0) {
    lines.push("")
    lines.push(`Confirmed findings with no verdict (${adversarial.missing.length}):`)
    for (const entry of adversarial.missing.slice(0, 60)) {
      lines.push(`- \`${entry.path}:${entry.line}\` **${entry.ruleId}** — \`${entry.id}\``)
    }
    if (adversarial.missing.length > 60) {
      lines.push(`- … ${adversarial.missing.length - 60} more confirmed finding(s) without a verdict`)
    }
  }
  lines.push("")
  lines.push("## Cost and latency")
  lines.push("")
  const costRows: string[][] = [["source files in scope", String(data.cost.targets)]]
  if (data.cost.graphFiles !== undefined) costRows.push(["graph files", String(data.cost.graphFiles)])
  if (data.cost.structuredFiles !== undefined) {
    costRows.push(["files with structured AST", String(data.cost.structuredFiles)])
  }
  costRows.push(
    ["detector families", String(data.cost.detectorFamilies)],
    ["baseline entries compared", String(data.cost.baselineEntries)],
    ["clean-corpus cases", String(data.cost.precisionCases)],
    ["findings", String(data.cost.findings)],
    ["agent cells", String(data.cost.agentCells)],
    ["agent spend (USD)", data.cost.agentCostUsd.toFixed(4)],
    ["cache hits", String(data.cost.cacheHits)],
    ...(data.cost.agentTokens !== undefined ? [["agent tokens", String(data.cost.agentTokens)]] : []),
  )
  lines.push(...renderMarkdownTable(["measure", "value"], costRows, ["left", "right"]))
  lines.push("")
  lines.push(
    "Measured wall-clock latency is deliberately not rendered: it differs between identical runs and would break the byte-for-byte guarantee. The runner's own log carries the timings.",
  )
  lines.push("")
  lines.push("## Reproduction")
  lines.push("")
  lines.push("```sh")
  lines.push(data.command)
  lines.push("```")
  lines.push("")
  lines.push(
    "The report is deterministic for the same version and `--date` over the same tree: it reads no clock, no locale and no local seen-state, and it records no HEAD, so the bytes do not change merely because the artifact itself was committed.",
  )
  lines.push(
    "Provenance comes from git history: the artifact is committed alongside the tree it describes.",
  )
  lines.push("")
  return lines.join("\n")
}

/** Default artifact path for a release version. */
export function releaseReportPath(root: string, version: string): string {
  return join(root, RELEASES_DIR, `${version}-audit.md`)
}

/**
 * Conventional attestation file for a release: `docs/attestations/<version>/audit-confirmed.json`.
 * The release report picks this up when no `--attestations` file is passed, so
 * one release command fills the adversarial section without a manual flag.
 */
export function releaseAttestationPath(root: string, version: string): string {
  return join(root, "docs", "attestations", version, "audit-confirmed.json")
}

/** Default artifact path for the on-demand full report. */
/** Project audit artifact: `docs/audit/<date>-project-audit.md`. */
export function fullReportPath(root: string, date: string): string {
  return join(root, AUDIT_DIR, `${date}-project-audit.md`)
}

/** Completion audit artifact: `docs/audit/<date>-completion-audit.md`. */
export function completionReportPath(root: string, date: string): string {
  return join(root, AUDIT_DIR, `${date}-completion-audit.md`)
}

/** Sidecar paths derived from the markdown artifact path. */
function sidecarPaths(markdownPath: string): AuditReportSidecars {
  const stem = markdownPath.replace(/\.md$/i, "")
  return { json: `${stem}.json`, sarif: `${stem}.sarif.json` }
}

function writeSidecars(data: AuditReportData, markdownPath: string): AuditReportSidecars {
  const paths = sidecarPaths(markdownPath)
  mkdirSync(dirname(paths.json), { recursive: true })
  writeFileSync(paths.json, JSON.stringify(data, null, 2) + "\n", "utf-8")
  const sarif = toSarif(data.confirmed.concat(data.hypothesis), { toolVersion: data.version })
  const run = sarif.runs[0]
  if (run) {
    run.properties = {
      audit: { variant: data.variant, layer: data.layer, version: data.version, date: data.date },
    }
  }
  writeFileSync(paths.sarif, JSON.stringify(sarif, null, 2) + "\n", "utf-8")
  return paths
}

/**
 * Write the JSON and SARIF sidecars for an already-built report. The caller
 * owns the markdown write (the audit-button path writes it atomically), so the
 * sidecars are emitted only after the markdown is safely in place.
 */
export function writeAuditSidecars(markdownPath: string, report: AuditReportResult): AuditReportSidecars {
  const { path: _path, markdown: _markdown, sidecars: _sidecars, ...data } = report
  return writeSidecars(data, markdownPath)
}

function reproductionCommand(
  variant: AuditReportVariant,
  version: string,
  date: string,
  options: AuditReportOptions,
  attestations: boolean,
): string {
  const parts =
    variant === "release"
      ? ["bun run audit:release-report", `--version ${version}`, `--date ${date}`]
      : variant === "completion"
        ? ["bun run scripts/verify-roadmap.ts --all", "# the completion artifact is written by the roadmap audit"]
        : ["bun run audit:full-report", `--date ${date}`]
  if (options.baselineRef) parts.push(`--baseline-ref ${options.baselineRef}`)
  if (options.puppetmaster) parts.push("--puppetmaster")
  if (attestations) parts.push("--attestations <file>")
  return parts.join(" ")
}

/**
 * Run the project audit and build (and by default write) a report. Both variants
 * share this builder and `renderAuditReport`; only the header, the default path
 * and the sidecar default differ.
 *
 * Injected dependencies exist for tests; production uses the shipping audit.
 */
export async function buildAuditReport(
  options: AuditReportOptions,
  deps: ReleaseReportDeps = {},
): Promise<AuditReportResult> {
  const root = options.root
  const variant = options.variant ?? "release"
  const version = (options.version ?? readReleaseVersion(root)).trim()
  if (version === "") throw new Error("audit report version must not be empty")
  // The release path supplies the version-keyed file automatically. An explicit
  // `attestations` text still wins (tests, embedding, a non-default file).
  const defaultAttestationPath = variant === "release" ? releaseAttestationPath(root, version) : undefined
  const attestations =
    options.attestations ??
    (defaultAttestationPath && existsSync(defaultAttestationPath)
      ? readFileSync(defaultAttestationPath, "utf-8")
      : undefined)
  const date = resolveReportDate(root, options.date, deps.gitText)

  const legalAttestations = options.legalAttestations
    ? parseLegalAttestationText(options.legalAttestations)
    : undefined
  const uiAttestations = options.uiAttestations ? parseUiAttestationText(options.uiAttestations) : undefined
  const workflow = await (deps.runWorkflow ??
    ((input) =>
      runAuditWorkflow({
        root: input.root,
        mode: "full",
        seenPath: null,
        codeQuality: true,
        security: true,
        legal: true,
        design: true,
        ui: true,
        nocowboy: options.nativeGates === false ? { gateRunner: skippedGateRunner } : true,
        ...(legalAttestations ? { legalAttestations } : {}),
        ...(uiAttestations ? { uiAttestations } : {}),
        ...(options.puppetmaster ? { puppetmaster: true } : {}),
      })))({
    root,
  })
  const precision = await (deps.precision ?? (async () => buildPrecisionReport(await scanCleanCorpus())))()
  const notesPath = join(root, AUDIT_BASELINE_NOTES_PATH)
  const notes = existsSync(notesPath) ? loadBaselineNotes(notesPath) : undefined
  const now = deps.now ?? new Date(`${date}T00:00:00Z`)
  const boundary = scanBoundaryProject(root, {
    allowlist: loadBoundaryAllowlist(join(root, BOUNDARY_ALLOWLIST_PATH)),
  }).findings
  const detectors = summarizeDetectors({
    root,
    current: {
      graph: workflow.findings.filter((finding) => finding.ruleId.startsWith("graph/")),
      workflow: workflow.findings,
      boundary,
    },
    ...(options.baselineRef ? { baselineRef: options.baselineRef } : {}),
    ...(notes ? { notes } : {}),
    now,
    ...(deps.gitText ? { git: deps.gitText } : {}),
  })
  const marketLayer = variant === "full"
  const profileAttempt = marketLayer ? await attemptSection(() => runArtifactProfiles(root)) : undefined
  const apiAttempt = marketLayer ? await attemptSection(() => runApiAudit(root)) : undefined
  const databaseAttempt = marketLayer ? await attemptSection(() => runDatabaseAudit(root)) : undefined
  const depsAttempt =
    marketLayer && !options.deps
      ? await attemptSection(() => runDependencyAudit({ root, baselinePath: null }))
      : undefined
  const mcpAttempt = marketLayer ? await attemptSection(() => runMcpAudit({ root, includeProject: true })) : undefined
  const depsReport = options.deps ?? (depsAttempt?.ok ? depsAttempt.value : undefined)
  const api = apiAttempt?.ok ? apiAttempt.value : undefined
  const database = databaseAttempt?.ok ? databaseAttempt.value : undefined
  const mcp = marketLayer ? buildMarketMcpReport(root, mcpAttempt, profileAttempt) : undefined
  const adapterFindings =
    marketLayer && profileAttempt
      ? dedupeFindings([
          ...(profileAttempt.ok ? profileAttempt.value.findings : []),
          ...(api ? api.findings : []),
          ...(database ? database.findings : []),
          ...(depsReport ? depsReport.findings : []),
        ])
      : []
  const workflowIds = new Set(workflow.findings.map((finding) => finding.id))
  const extraFindings = adapterFindings
    .filter((finding) => !workflowIds.has(finding.id))
    .sort(
      (left, right) =>
        compareCodepoints(left.ruleId, right.ruleId) || compareCodepoints(left.path, right.path) || left.line - right.line,
    )
  const reportConfirmed = workflow.sections.confirmed.concat(
    extraFindings.filter((finding) => finding.confidence === "confirmed"),
  )
  const reportHypothesis = workflow.sections.hypothesis.concat(
    extraFindings.filter((finding) => finding.confidence === "hypothesis"),
  )

  const runPuppetMaster = deps.runPuppetMaster ?? ((input: { root: string; runGates: boolean }) => runPuppetMasterAudit(input))
  const puppetMaster =
    options.puppetMaster ??
    workflow.puppetMaster ??
    (options.puppetmaster ? await runPuppetMaster({ root, runGates: true }) : undefined)
  const adversarial = await verifyAttested(workflow.findings, workflow.sections.confirmed, attestations)
  if (options.requireVerdicts && adversarial.missing.length > 0) {
    const where = defaultAttestationPath ? `record them in ${defaultAttestationPath}` : "pass --attestations <file>"
    throw new Error(
      `audit release-report: ${adversarial.missing.length} confirmed finding(s) have no independent verdict; ${where}`,
    )
  }

  // The audit's own quality measurement. It runs the deterministic corpora, so
  // it is a real self-audit rather than a reported constant.
  const qualityGate = deps.qualityGate
    ? await deps.qualityGate({ root, confirmedFindings: workflow.sections.confirmed })
    : await buildSelfAuditGate({
        root,
        confirmedFindings: workflow.sections.confirmed,
        artifacts: workflowArtifacts(workflow),
      })

  const semantic = workflow.semantic
  const semanticConfirmed = new Set(workflow.sections.confirmed.map((finding) => finding.id))
  const semanticByDomain = new Map<string, { domain: string; findings: number; confirmed: number }>()
  for (const result of semantic?.results ?? []) {
    const domain = result.domain ?? "semantic"
    const row = semanticByDomain.get(domain) ?? { domain, findings: 0, confirmed: 0 }
    row.findings += result.findings.length
    row.confirmed += result.findings.filter((finding) => semanticConfirmed.has(finding.id)).length
    semanticByDomain.set(domain, row)
  }
  const agent = semantic
    ? {
        ...(semantic.usage?.model ? { model: semantic.usage.model } : {}),
        ...(semantic.usage ? { calls: semantic.usage.calls } : {}),
        ...(semantic.usage?.tokens !== undefined ? { tokens: semantic.usage.tokens } : {}),
        costUsd: semantic.costUsd,
        elapsedMs: semantic.elapsedMs,
        cacheHits: semantic.cacheHits,
        checked: semantic.coverage.checked.length,
        unchecked: semantic.coverage.unchecked.length,
        findings: semantic.findings.length,
        byDomain: [...semanticByDomain.values()].sort((left, right) => right.findings - left.findings || compareCodepoints(left.domain, right.domain)),
        ...(semantic.policy ? { policy: semantic.policy } : {}),
      }
    : undefined
  const requirements = workflow.requirements
    ? {
        total: workflow.requirements.coverage.total,
        mapped: workflow.requirements.coverage.mapped,
        scan: workflow.requirements.coverage.scan,
        unchecked: workflow.requirements.coverage.unchecked,
        rows: workflow.requirements.coverage.entries.map((entry) => ({
          id: entry.id,
          source: entry.source,
          status: entry.status,
          subsystems: entry.subsystems,
          files: entry.files,
          reason: entry.reason,
        })),
      }
    : undefined
  const routing = workflow.routing
    ? {
        cells: workflow.routing.cells.length,
        checked: workflow.routing.ran.length,
        unchecked: workflow.routing.unchecked.length,
        rows: workflow.routing.cells.map((cell) => ({
          cell: `${cell.domain}:${cell.stack}:${cell.module}:${cell.language}`,
          files: cell.paths.length,
          status: workflow.routing!.ran.includes(`${cell.domain}:${cell.stack}:${cell.module}:${cell.language}`)
            ? ("checked" as const)
            : ("unchecked" as const),
        })),
      }
    : undefined
  const devops = options.devops ?? runDevopsAudit(root)
  const performance = options.performance ?? runPerfAudit(root)
  const baselineIds = loadBaseline(join(root, AUDIT_BASELINES.workflow))
    .findings.map((entry) => entry.id)
    .sort()
  const previousRun = marketLayer ? readPreviousRun(root, date) : undefined
  const marketCost = {
    filesInScope: workflow.targets.length,
    agentCells: semantic?.coverage.checked.length ?? 0,
    agentCostUsd: semantic?.costUsd ?? 0,
    cacheHits: semantic?.cacheHits ?? 0,
  }
  const market =
    marketLayer && mcp
      ? buildMarketSummary({
          version,
          date,
          layer: "project-audit",
          agentRan: semantic !== undefined,
          scanFindings: workflow.findings.length,
          confirmed: reportConfirmed,
          hypothesis: reportHypothesis,
          domainFindings: extraFindings.length,
          filesInScope: workflow.targets.length,
          domains: buildDomainLedger(
            marketDomains({
              ...(workflow.ui ? { ui: workflow.ui } : {}),
              ...(workflow.design ? { design: workflow.design } : {}),
              ...(workflow.security ? { security: workflow.security } : {}),
              ...(workflow.legal ? { legal: workflow.legal } : {}),
              ...(api ? { api } : {}),
              ...(database ? { database } : {}),
              devops,
              ...(depsReport ? { deps: depsReport } : {}),
              performance,
              ...(workflow.codeQuality ? { codeQuality: workflow.codeQuality } : {}),
              failures: {
                ...(apiAttempt && !apiAttempt.ok ? { api: apiAttempt.error } : {}),
                ...(databaseAttempt && !databaseAttempt.ok ? { db: databaseAttempt.error } : {}),
                ...(depsAttempt && !depsAttempt.ok ? { deps: depsAttempt.error } : {}),
              },
            }),
          ),
          profiles: profileAttempt?.ok ? profileAttempt.value.profiles : [],
          ...(profileAttempt && !profileAttempt.ok ? { profileFailure: profileAttempt.error } : {}),
          stacks: workflow.stacks.coverage,
          mcp,
          uncheckedZones: workflow.sections.unchecked.length,
          uncheckedRequirements: requirements?.unchecked ?? 0,
          unverifiedConfirmed: adversarial.unattested,
          knownFindingIds: new Set(baselineIds),
          ...(previousRun ? { previous: previousRun } : {}),
          cost: marketCost,
        })
      : undefined
  const data: AuditReportData = {
    variant,
    layer: variant === "completion" ? "completion-audit" : variant === "release" ? "release" : "project-audit",
    version,
    date,
    mode: "full",
    ...(options.baselineRef ? { baselineRef: options.baselineRef } : {}),
    findings: reportConfirmed.length + reportHypothesis.length,
    confirmed: reportConfirmed,
    hypothesis: reportHypothesis,
    unchecked: workflow.sections.unchecked,
    ...(workflow.graph
      ? {
          graph: {
            findings: workflow.graph.findings,
            files: workflow.graph.stats.files,
            structuredFiles: workflow.graph.stats.structuredFiles,
            selfReexports: workflow.graph.selfReexports,
          },
        }
      : {}),
    detectors,
    ...(workflow.codeQuality ? { codeQuality: workflow.codeQuality } : {}),
    ...(workflow.security ? { security: workflow.security } : {}),
    ...(workflow.legal ? { legal: workflow.legal } : {}),
    ...(workflow.design ? { design: workflow.design } : {}),
    ...(workflow.ui ? { ui: workflow.ui } : {}),
    ...(workflow.nocowboy ? { nocowboy: workflow.nocowboy } : {}),
    ...(workflow.stacks.coverage.length > 0 ? { stacks: workflow.stacks.coverage } : {}),
    ...(workflow.rustGui ? { rustGui: workflow.rustGui } : {}),
    ...(api ? { api } : {}),
    ...(database ? { database } : {}),
    ...(mcp ? { mcp } : {}),
    ...(market ? { market } : {}),
    ...(marketLayer ? { baselineIds } : {}),
    precision,
    adversarial,
    ...(agent ? { agent } : {}),
    ...(requirements ? { requirements } : {}),
    ...(routing ? { routing } : {}),
    ...(options.review ? { review: options.review } : {}),
    cost: {
      targets: workflow.targets.length,
      ...(workflow.graph
        ? { graphFiles: workflow.graph.stats.files, structuredFiles: workflow.graph.stats.structuredFiles }
        : {}),
      detectorFamilies: detectors.length,
      baselineEntries: detectors.reduce((sum, detector) => sum + detector.after, 0),
      precisionCases: precision.cases,
      findings: reportConfirmed.length + reportHypothesis.length,
      agentCells: semantic?.coverage.checked.length ?? 0,
      agentCostUsd: semantic?.costUsd ?? 0,
      ...(semantic?.usage?.tokens !== undefined ? { agentTokens: semantic.usage.tokens } : {}),
      cacheHits: semantic?.cacheHits ?? 0,
    },
    ...(options.sandbox ? { sandbox: options.sandbox } : {}),
    ...(qualityGate ? { qualityGate } : {}),
    command: options.command?.trim() || reproductionCommand(variant, version, date, options, attestations !== undefined),
    ...(depsReport ? { deps: depsReport } : {}),
    devops,
    performance,
    ...(puppetMaster ? { puppetMaster } : {}),
  }
  const markdown = renderAuditReport(data)
  const path =
    options.output ??
    (variant === "release"
      ? releaseReportPath(root, version)
      : variant === "completion"
        ? completionReportPath(root, date)
        : fullReportPath(root, date))
  let sidecars: AuditReportSidecars | undefined
  if (options.write !== false) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, markdown, "utf-8")
    if (options.sidecars ?? variant === "full") sidecars = writeSidecars(data, path)
  }
  return { ...data, path, markdown, ...(sidecars ? { sidecars } : {}) }
}

/** Release artifact: `docs/releases/<version>-audit.md`. */
export async function buildReleaseReport(
  options: ReleaseReportOptions,
  deps: ReleaseReportDeps = {},
): Promise<AuditReportResult> {
  return buildAuditReport({ ...options, variant: "release" }, deps)
}
