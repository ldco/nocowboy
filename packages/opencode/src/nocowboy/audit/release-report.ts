/**
 * Self-application release report.
 *
 * The audit is only credible if it is run on NoCowboy itself and the result is
 * published with the release. This module turns one full audit run into a
 * deterministic markdown artifact, `docs/releases/<version>-audit.md`:
 *
 *   - run summary (scope, confirmed/hypothesis, unchecked zones);
 *   - findings by language and by rule;
 *   - baseline counts, shrink (fixed ids, top rules, age) and the release
 *     budget verdict for graph, workflow and boundary;
 *   - clean-corpus precision (hits/confirmed/false per rule);
 *   - adversarial verification verdicts when an attestation file is supplied;
 *   - the exact command that reproduces the report.
 *
 * Determinism: the date is an explicit input (`--date`), the last commit date,
 * or `SOURCE_DATE_EPOCH`. The report never reads the clock, and a second run on
 * the same inputs produces the same bytes. The version is an explicit input or
 * `packages/opencode/package.json`.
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
import { groupFindingsByLanguage } from "./report"
import { buildShrinkReport, type ShrinkReport } from "./shrink-report"
import { runAuditWorkflow, type AuditWorkflowResult } from "./workflow"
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
const KINDS: readonly AuditBaselineKind[] = ["graph", "workflow", "boundary"]
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

interface ReleaseReportOptions {
  /** Repository root to audit. */
  root: string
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
  /** Artifact path; defaults to `docs/releases/<version>-audit.md` under the root. */
  output?: string
  /** Write the artifact; defaults to true. `false` returns the markdown only. */
  write?: boolean
  /**
   * Override the reproduce command in the artifact. The audit-button path
   * writes this report to docs/audit/<date>-audit.md and must name its own
   * entry point instead of the release script.
   */
  command?: string
}

export interface ReleaseReportDeps {
  runWorkflow?: (options: { root: string }) => Promise<AuditWorkflowResult>
  precision?: () => Promise<PrecisionReport>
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
  /** `null` when no attestation file was supplied. */
  supplied: boolean
  findings: number
  confirmed: number
  rejected: number
  unverified: number
  precision: number | null
  rejectedFindings: Array<{ id: string; path: string; line: number; reason: string }>
  note: string
}

interface ReleaseReportData {
  version: string
  date: string
  commit: string
  mode: "full"
  baselineRef?: string
  findings: number
  confirmed: AuditFinding[]
  hypothesis: AuditFinding[]
  unchecked: AuditWorkflowResult["sections"]["unchecked"]
  graph?: AuditWorkflowResult["graph"]
  detectors: DetectorSummary[]
  precision: PrecisionReport
  adversarial: AdversarialSummary
  /** The command that reproduces this exact artifact. */
  command: string
}

interface ReleaseReportResult extends ReleaseReportData {
  path: string
  markdown: string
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
 * Without an attestation file the section says so explicitly; it never reports
 * an unverified result as "confirmed".
 */
async function verifyAttested(
  findings: readonly AuditFinding[],
  attestations: string | undefined,
): Promise<AdversarialSummary> {
  if (!attestations) {
    return {
      supplied: false,
      findings: 0,
      confirmed: 0,
      rejected: 0,
      unverified: 0,
      precision: null,
      rejectedFindings: [],
      note: "not run: no independent verifier attestation was supplied (pass --attestations <file>)",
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
  return {
    supplied: true,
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
      report.totals.unverified > 0
        ? `${report.totals.unverified} attested finding(s) could not be decided by the recorded verdicts`
        : "every attested finding received a recorded verdict",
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

function mdEscape(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n/g, " ")
}

function findingLine(finding: AuditFinding): string {
  return `- \`${finding.path}:${finding.line}\` **${finding.ruleId}** — ${mdEscape(finding.message)}`
}

/** Pure renderer: the same data always produces the same markdown. */
function renderReleaseReport(data: ReleaseReportData): string {
  const lines: string[] = []
  lines.push(`# NoCowboy ${data.version} — self-application audit`)
  lines.push("")
  lines.push(`- **Version:** \`${data.version}\``)
  lines.push(`- **Generated:** ${data.date}`)
  lines.push(`- **Commit:** \`${data.commit}\``)
  lines.push(`- **Mode:** \`${data.mode}\``)
  lines.push(`- **Reference baseline:** ${data.baselineRef ? `\`${data.baselineRef}\`` : "working tree"}`)
  lines.push(`- **Reproduce:** \`${data.command}\``)
  lines.push("")
  lines.push("## Run summary")
  lines.push("")
  lines.push(`- Findings: **${data.findings}** (confirmed ${data.confirmed.length}, hypothesis ${data.hypothesis.length})`)
  lines.push(`- Unchecked zones: **${data.unchecked.length}**`)
  if (data.graph) {
    lines.push(
      `- Graph: ${data.graph.stats.files} source file(s), ${data.graph.stats.structuredFiles} with structured AST, ${data.graph.findings} finding(s)`,
    )
  }
  lines.push("")
  lines.push("## Findings by language")
  lines.push("")
  lines.push("| language | findings |")
  lines.push("| --- | ---: |")
  for (const group of groupFindingsByLanguage(data.confirmed.concat(data.hypothesis))) {
    lines.push(`| ${group.language} | ${group.findings.length} |`)
  }
  lines.push("")
  lines.push("## Findings by rule")
  lines.push("")
  lines.push("| rule | findings | confirmed |")
  lines.push("| --- | ---: | ---: |")
  for (const row of ruleRows(data.confirmed.concat(data.hypothesis))) {
    lines.push(`| \`${row.ruleId}\` | ${row.count} | ${row.confirmed} |`)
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
  if (data.unchecked.length === 0) {
    lines.push("None — every detected language had a rule or a semantic pass.")
  } else {
    for (const zone of data.unchecked) lines.push(`- ${zone.subsystem} (${zone.language}): ${zone.reason}`)
  }
  lines.push("")
  lines.push("## Baseline and shrink")
  lines.push("")
  lines.push("| detector | before | after | fixed | new | unseen | budget |")
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | --- |")
  for (const detector of data.detectors) {
    const budget = detector.budget
      ? `${detector.budget.current} / ${detector.budget.target} ${detector.budget.ok ? "OK" : `OVER by ${detector.budget.excess}`}`
      : "no budget"
    lines.push(
      `| \`${detector.kind}\` | ${detector.before} | ${detector.after} | ${detector.fixed} | ${detector.new} | ${detector.unseen} | ${budget} |`,
    )
  }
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
  lines.push("| rule | hits | confirmed | false | FP rate | posture |")
  lines.push("| --- | ---: | ---: | ---: | ---: | --- |")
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
  for (const rule of [...precisionRows.values()].sort((left, right) => left.ruleId.localeCompare(right.ruleId))) {
    const fpRate = rule.hits === 0 ? 0 : rule.false / rule.hits
    lines.push(
      `| \`${rule.ruleId}\` | ${rule.hits} | ${rule.confirmed} | ${rule.false} | ${(fpRate * 100).toFixed(1)}% | ${rule.downgraded ? "hypothesis (downgraded)" : rule.posture} |`,
    )
  }
  lines.push("")
  lines.push("## Adversarial verification")
  lines.push("")
  const adversarial = data.adversarial
  if (!adversarial.supplied) {
    lines.push(adversarial.note)
  } else {
    lines.push(
      `- Attested findings: ${adversarial.findings} (confirmed ${adversarial.confirmed}, rejected ${adversarial.rejected}, unverified ${adversarial.unverified})`,
    )
    lines.push(`- Precision: ${adversarial.precision === null ? "n/a (no decided findings)" : adversarial.precision.toFixed(2)}`)
    lines.push(`- ${adversarial.note}`)
    for (const rejected of adversarial.rejectedFindings) {
      lines.push(`- Rejected \`${rejected.id}\` ${rejected.path}:${rejected.line} — ${mdEscape(rejected.reason)}`)
    }
  }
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

/** Default artifact path for a version. */
export function releaseReportPath(root: string, version: string): string {
  return join(root, RELEASES_DIR, `${version}-audit.md`)
}

/**
 * Run the full audit and build (and by default write) the release report.
 * Injected dependencies exist for tests; production uses the shipping audit.
 */
export async function buildReleaseReport(
  options: ReleaseReportOptions,
  deps: ReleaseReportDeps = {},
): Promise<ReleaseReportResult> {
  const root = options.root
  const version = (options.version ?? readReleaseVersion(root)).trim()
  if (version === "") throw new Error("release version must not be empty")
  const date = resolveReportDate(root, options.date, deps.gitText)
  // Call the default explicitly: a function passed as a default value is a
  // reference the graph sees only as a value, not as an execution path.
  const git = deps.gitText ?? ((args: readonly string[], cwd: string) => defaultGitText(args, cwd))
  const commit = git(["rev-parse", "--short=12", "HEAD"], root) ?? "unknown"

  const workflow = await (deps.runWorkflow ?? ((input) => runAuditWorkflow({ root: input.root, mode: "full", seenPath: null })))({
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
  const adversarial = await verifyAttested(workflow.findings, options.attestations)

  const commandParts = ["bun run audit:release-report", `--version ${version}`, `--date ${date}`]
  if (options.baselineRef) commandParts.push(`--baseline-ref ${options.baselineRef}`)
  if (options.attestations) commandParts.push("--attestations <file>")
  const data: ReleaseReportData = {
    version,
    date,
    commit,
    mode: "full",
    ...(options.baselineRef ? { baselineRef: options.baselineRef } : {}),
    findings: workflow.findings.length,
    confirmed: workflow.sections.confirmed,
    hypothesis: workflow.sections.hypothesis,
    unchecked: workflow.sections.unchecked,
    ...(workflow.graph ? { graph: workflow.graph } : {}),
    detectors,
    precision,
    adversarial,
    command: options.command?.trim() || commandParts.join(" "),
  }
  const markdown = renderReleaseReport(data)
  const path = options.output ?? releaseReportPath(root, version)
  if (options.write !== false) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, markdown, "utf-8")
  }
  return { ...data, path, markdown }
}
