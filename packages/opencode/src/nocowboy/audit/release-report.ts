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
import { renderCodeQualitySection, type CodeQualityReport } from "./rules/code-quality-report"
import { renderSecuritySection, type SecurityReport } from "./rules/security"
import { renderLegalSection } from "./legal/report"
import { parseLegalAttestationText, type LegalResult } from "./legal/scanner"
import { renderDepsSection, type DepsAuditReport } from "./deps/report"
import { renderDevopsSection, runDevopsAudit, type DevopsAuditResult } from "./rules/devops"
import { renderPuppetMasterSection } from "./stacks/profiles/puppetmaster-report"
import { runPuppetMasterAudit } from "./stacks/profiles/puppetmaster"
import type { PuppetMasterAuditResult } from "./stacks/profiles/puppetmaster-types"
import { buildShrinkReport, type ShrinkReport } from "./shrink-report"
import {
  renderNoCowboySection,
  renderNoCowboySummary,
  type NoCowboyProfileResult,
} from "./stacks/profiles/nocowboy"
import { GRAPH_RULE_IDS, type SelfReexportCoverage } from "./rules/graph"
import { runAuditWorkflow, type AuditWorkflowResult } from "./workflow"
import { renderStackSection } from "./stacks/report"
import type { StackPackCoverage } from "./stacks/types"
import type { AuditFinding } from "./finding"
import {
  createAttestationRunner,
  defaultVerifierConfig,
  parseAttestationFile,
  verifyFindings,
  type VerificationReport,
} from "./verify/verifier"

const PACKAGE_VERSION_PATH = "packages/opencode/package.json"
const RELEASES_DIR = "docs/releases"
const AUDIT_DIR = "docs/audit"
const KINDS: readonly AuditBaselineKind[] = ["graph", "workflow", "boundary"]
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Which artifact a report is: the release one or the on-demand full one. */
type AuditReportVariant = "release" | "full"

interface AuditReportOptions {
  /** Repository root to audit. */
  root: string
  /** Artifact variant; defaults to `release`. */
  variant?: AuditReportVariant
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
  /** Pre-computed PuppetMaster audit; omitted means the builder runs the static profile. */
  puppetMaster?: PuppetMasterAuditResult
  /** Opt-in: run the PM4 profile (static + native gates) and render its section. */
  puppetmaster?: boolean
}

/** Compatibility name for the release-only option set. */
type ReleaseReportOptions = Omit<AuditReportOptions, "variant">

export interface ReleaseReportDeps {
  runWorkflow?: (options: { root: string }) => Promise<AuditWorkflowResult>
  precision?: () => Promise<PrecisionReport>
  /** Test/embedding seam for the PM4 profile; gates run only when `runGates` is true. */
  runPuppetMaster?: (options: { root: string; runGates: boolean }) => Promise<PuppetMasterAuditResult | undefined>
  readText?: (path: string) => string
  gitText?: (args: readonly string[], cwd: string) => string | undefined
  now?: Date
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
  version: string
  date: string
  commit: string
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
  precision: PrecisionReport
  adversarial: AdversarialSummary
  cost: CostSummary
  /** The command that reproduces this exact artifact. */
  command: string
  /** Supply-chain dependency audit, when one was supplied by the caller. */
  deps?: DepsAuditReport
  /** Devops domain (tool detection + adapters); absent when the scan did not run. */
  devops?: DevopsAuditResult
  /** PuppetMaster 4 profile; absent for a non-PM4 tree. */
  puppetMaster?: PuppetMasterAuditResult
  /** NoCowboy project profile: the harness's own artifact composition and gates. */
  nocowboy?: NoCowboyProfileResult
  /** Detected StackPacks and the unchecked framework holes. */
  stacks?: readonly StackPackCoverage[]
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

export function defaultGitText(args: readonly string[], cwd: string): string | undefined {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "ignore" })
  if (result.exitCode !== 0) return undefined
  const text = new TextDecoder().decode(result.stdout).trim()
  return text === "" ? undefined : text
}

/**
 * Deterministic date: explicit > last commit date > `SOURCE_DATE_EPOCH`. A
 * wall-clock fallback would make two runs differ, so it is refused instead.
 */
export function resolveReportDate(root: string, explicit?: string, git: ReleaseReportDeps["gitText"] = defaultGitText): string {
  if (explicit !== undefined) {
    if (!ISO_DATE.test(explicit)) throw new Error(`--date must be YYYY-MM-DD, got "${explicit}"`)
    return explicit
  }
  const commitDate = (git ?? defaultGitText)(["log", "-1", "--format=%cs"], root)
  if (commitDate && ISO_DATE.test(commitDate)) return commitDate
  const epoch = process.env.SOURCE_DATE_EPOCH
  if (epoch && /^\d+$/.test(epoch)) {
    const date = new Date(Number(epoch) * 1000).toISOString().slice(0, 10)
    if (ISO_DATE.test(date)) return date
  }
  throw new Error("cannot determine a deterministic date: pass --date or set SOURCE_DATE_EPOCH")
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
  return [...rows.values()].sort((left, right) => right.count - left.count || left.ruleId.localeCompare(right.ruleId))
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
    (left, right) => right.count - left.count || left.domain.localeCompare(right.domain),
  )
}

/** Escape a value for a markdown table cell. */
export function markdownCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n/g, " ")
}

/** One `##` section of a markdown report. */
export interface MarkdownSection {
  heading: string
  lines: readonly string[]
}

/**
 * Render a deterministic markdown table. Column alignment is per position;
 * every cell is escaped, so a value containing `|` cannot break the table.
 */
export function renderMarkdownTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  align: readonly ("left" | "right")[] = [],
): string[] {
  const separator = headers.map((_, index) => (align[index] === "right" ? "---:" : "---"))
  return [
    `| ${headers.join(" | ")} |`,
    `| ${separator.join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(markdownCell).join(" | ")} |`),
  ]
}

/**
 * Render a report document from its title, bullet metadata and sections. The
 * audit report and the feature evidence report share this renderer, so the two
 * artifacts cannot drift into two markdown dialects.
 */
export function renderMarkdownDocument(input: {
  title: string
  /** A blockquote note printed directly under the title (ownership marker). */
  note?: string
  meta?: readonly string[]
  sections: readonly MarkdownSection[]
}): string {
  const lines: string[] = [input.title, ""]
  if (input.note) lines.push(`> ${input.note}`, "")
  if (input.meta && input.meta.length > 0) lines.push(...input.meta, "")
  for (const section of input.sections) {
    lines.push(`## ${section.heading}`, "", ...section.lines, "")
  }
  return lines.join("\n")
}

function findingLine(finding: AuditFinding): string {
  return `- \`${finding.path}:${finding.line}\` **${finding.ruleId}** — ${markdownCell(finding.message)}`
}

function reportTitle(data: AuditReportData): string {
  return data.variant === "release"
    ? `# NoCowboy ${data.version} — self-application audit`
    : `# NoCowboy ${data.version} — full audit report`
}

/** Pure renderer: the same data always produces the same markdown. */
function renderAuditReport(data: AuditReportData): string {
  const lines: string[] = []
  lines.push(reportTitle(data))
  lines.push("")
  lines.push(`- **Version:** \`${data.version}\``)
  lines.push(`- **Generated:** ${data.date}`)
  lines.push(`- **Commit:** \`${data.commit}\``)
  lines.push(`- **Mode:** \`${data.mode}\``)
  lines.push(`- **Report:** \`${data.variant}\``)
  lines.push(`- **Reference baseline:** ${data.baselineRef ? `\`${data.baselineRef}\`` : "working tree"}`)
  lines.push(`- **Reproduce:** \`${data.command}\``)
  lines.push("")
  lines.push("## Run summary")
  lines.push("")
  const confirmedShare = data.findings === 0 ? 0 : (data.confirmed.length / data.findings) * 100
  lines.push(
    `- Findings: **${data.findings}** (confirmed ${data.confirmed.length}, hypothesis ${data.hypothesis.length}, confirmed share ${confirmedShare.toFixed(1)}%)`,
  )
  lines.push(`- Unchecked domains: **${data.unchecked.length}**`)
  if (data.graph) {
    lines.push(
      `- Graph: ${data.graph.files} source file(s), ${data.graph.structuredFiles} with structured AST, ${data.graph.findings} finding(s)`,
    )
    lines.push(
      `- Self re-exports: **${data.graph.selfReexports.statements}** statement(s) in ${data.graph.selfReexports.files.length} file(s) — namespace convention, non-blocking coverage`,
    )
  }
  if (data.nocowboy) lines.push(`- ${renderNoCowboySummary(data.nocowboy)}`)
  lines.push("")
  if (data.deps) {
    lines.push(renderDepsSection(data.deps))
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
  lines.push(...renderNoCowboySection(data.nocowboy))
  if (data.stacks && data.stacks.length > 0) lines.push(...renderStackSection(data.stacks))
  lines.push(...renderLegalSection(data.legal))
  lines.push(...renderSecuritySection(data.security))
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
  lines.push(`Unchecked domains: **${data.unchecked.length}**`)
  if (data.unchecked.length === 0) {
    lines.push("None — every detected language had a rule or a semantic pass.")
  } else {
    for (const zone of data.unchecked) lines.push(`- ${zone.subsystem} (${zone.language}): ${zone.reason}`)
  }
  lines.push("")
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
    .sort((left, right) => left.ruleId.localeCompare(right.ruleId))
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
    "The report is deterministic for the same version, commit and `--date`: it reads no clock and no local seen-state.",
  )
  lines.push(
    "`Commit:` names the audited tree's HEAD at generation time; the artifact itself is committed in the following commit.",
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
export function fullReportPath(root: string, date: string): string {
  return join(root, AUDIT_DIR, `${date}-audit.md`)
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
      audit: { variant: data.variant, version: data.version, date: data.date, commit: data.commit },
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
      : ["bun run audit:full-report", `--date ${date}`]
  if (options.baselineRef) parts.push(`--baseline-ref ${options.baselineRef}`)
  if (options.puppetmaster) parts.push("--puppetmaster")
  if (attestations) parts.push("--attestations <file>")
  return parts.join(" ")
}

/**
 * Run the full audit and build (and by default write) a report. Both variants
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
  // Call the default explicitly: a function passed as a default value is a
  // reference the graph sees only as a value, not as an execution path.
  const git = deps.gitText ?? ((args: readonly string[], cwd: string) => defaultGitText(args, cwd))
  const commit = git(["rev-parse", "--short=12", "HEAD"], root) ?? "unknown"

  const legalAttestations = options.legalAttestations
    ? parseLegalAttestationText(options.legalAttestations)
    : undefined
  const workflow = await (deps.runWorkflow ??
    ((input) =>
      runAuditWorkflow({
        root: input.root,
        mode: "full",
        seenPath: null,
        codeQuality: true,
        security: true,
        legal: true,
        nocowboy: true,
        ...(legalAttestations ? { legalAttestations } : {}),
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

  const data: AuditReportData = {
    variant,
    version,
    date,
    commit,
    mode: "full",
    ...(options.baselineRef ? { baselineRef: options.baselineRef } : {}),
    findings: workflow.findings.length,
    confirmed: workflow.sections.confirmed,
    hypothesis: workflow.sections.hypothesis,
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
    ...(workflow.nocowboy ? { nocowboy: workflow.nocowboy } : {}),
    ...(workflow.stacks.coverage.length > 0 ? { stacks: workflow.stacks.coverage } : {}),
    precision,
    adversarial,
    cost: {
      targets: workflow.targets.length,
      ...(workflow.graph
        ? { graphFiles: workflow.graph.stats.files, structuredFiles: workflow.graph.stats.structuredFiles }
        : {}),
      detectorFamilies: detectors.length,
      baselineEntries: detectors.reduce((sum, detector) => sum + detector.after, 0),
      precisionCases: precision.cases,
      findings: workflow.findings.length,
    },
    command: options.command?.trim() || reproductionCommand(variant, version, date, options, attestations !== undefined),
    ...(options.deps ? { deps: options.deps } : {}),
    devops: options.devops ?? runDevopsAudit(root),
    ...(puppetMaster ? { puppetMaster } : {}),
  }
  const markdown = renderAuditReport(data)
  const path =
    options.output ?? (variant === "release" ? releaseReportPath(root, version) : fullReportPath(root, date))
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
