/**
 * Scan merge gate (0 LLM).
 *
 * The deterministic scan nobody is forced to run is decorative. This module
 * turns it into one callable gate with a fixed contract, so every merge path
 * runs *the same* check. It is a gate, not an audit: no agent is called and the
 * artifact never claims semantic coverage.
 *
 *   0  clean      — every changed file was examined and no confirmed finding is new
 *   1  findings   — a new confirmed finding; the merge is blocked
 *   2  incomplete — a changed file could not be examined (unknown language, no
 *                   rule), or the semantic pass left unchecked zones; "clean"
 *                   for code nobody looked at is refused
 *
 * The gate is deliberately conservative about the baseline: it compares against
 * the baseline it is given (the trunk's for a merge), never one written by the
 * branch being merged. Otherwise a branch could accept its own defect and pass.
 *
 * `scripts/audit-ci.ts` is the CLI face of this module (CI + hooks), and
 * `worktree finish` calls the same code in `roadmap/task-worktree.ts`.
 */

import { existsSync } from "node:fs"
import { join } from "node:path"
import { AUDIT_BASELINES } from "./baseline"
import { isAuditScopePath } from "./capability"
import type { AuditFinding } from "./finding"
import { AUDIT_EXIT_CLEAN, AUDIT_EXIT_FINDINGS, AUDIT_EXIT_INCOMPLETE } from "./incremental-run"
import { gitChangedFiles, runAuditWorkflow } from "./workflow"
import { AUDIT_WORKFLOW_CACHE_PATH } from "./workflow-cache"

export const MERGE_GATE_EXIT_CLEAN = AUDIT_EXIT_CLEAN
export const MERGE_GATE_EXIT_FINDINGS = AUDIT_EXIT_FINDINGS
export const MERGE_GATE_EXIT_INCOMPLETE = AUDIT_EXIT_INCOMPLETE

/** The portable CI entry point. The harness prefers it when the repo ships it. */
export const AUDIT_CI_SCRIPT = "scripts/audit-ci.ts"

export type MergeGateMode = "diff" | "full"
export type MergeGateOutcome = "clean" | "findings" | "incomplete"

export interface MergeGateOptions {
  /** Root of the tree being audited (a worktree for a merge, the checkout for CI). */
  root: string
  /** `diff` audits the changed files and their one-hop zone; `full` audits everything. */
  mode?: MergeGateMode
  /** Explicit changed files; diff mode reads git when omitted. */
  changed?: readonly string[]
  /** Diff mode: compare against `<base>...HEAD` (the PR case). */
  base?: string
  /** Diff mode: audit the index (the pre-commit case). */
  staged?: boolean
  /** Baseline file; defaults to the tracked workflow baseline under `root`. */
  baselinePath?: string
  /** Limit the run to one language or extension. */
  language?: string
  /**
   * Persistent run cache. Defaults to the gitignored workflow cache under
   * `root`; `null` disables it. A warm run on an unchanged tree replays the
   * cached detector pass, and the ratchet still runs against the current
   * baseline.
   */
  cachePath?: string | null
  /**
   * Test/embedding seam: the workflow runner. The gate short-circuits before it
   * is reached when no changed file is in audit scope, and tests assert exactly
   * that by passing a runner that must not be called.
   */
  runWorkflow?: typeof runAuditWorkflow
}

export interface MergeGateFinding {
  id: string
  ruleId: string
  severity: string
  path: string
  line: number
  message: string
  /** The detector's reproduction, or the gate command that re-checked this file. */
  repro: string
}

export interface MergeGateResult {
  /** Exit 0: nothing new and everything changed was examined. */
  ok: boolean
  outcome: MergeGateOutcome
  exitCode: number
  mode: MergeGateMode
  root: string
  changed: string[]
  /** Files the run scanned (changed files plus their one-hop graph zone). */
  audited: number
  /** Changed audit-scope files the run could not examine. */
  uncoveredChanged: string[]
  /** New confirmed findings that fail the run, with file:line and repro. */
  blockers: MergeGateFinding[]
  /** Baseline entries this run examined and found gone (shrink signal). */
  fixed: number
  /** New findings that are not confirmed; visible, never blocking. */
  hypothesis: number
  /** New confirmed findings below the threshold or contained by precision. */
  nonBlocking: number
  baseline: string
  /** Human-readable, actionable report; always ends with a `next:` line on failure. */
  text: string
}

/** Repository-relative, forward-slash, deduped and sorted. */
function normalizeAll(values: readonly string[]): string[] {
  const out = new Set<string>()
  for (const value of values) {
    const path = value.trim().replace(/\\/g, "/").replace(/^\.\//, "")
    if (path) out.add(path)
  }
  return [...out].sort()
}

function gitOutput(root: string, args: readonly string[]): string[] {
  const result = Bun.spawnSync(["git", ...args], { killSignal: "SIGKILL", timeout: 60_000, cwd: root, stdout: "pipe", stderr: "ignore" })
  if (result.exitCode !== 0) return []
  return result.stdout
    .toString()
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
}

export interface ChangedSelection {
  root: string
  /** Explicit file list; wins over every git selection. */
  explicit?: readonly string[]
  /** Compare against this ref (`<base>...HEAD`): the PR case. */
  base?: string
  /** The index (`git diff --cached`): the pre-commit case. */
  staged?: boolean
}

/**
 * The files a merge (or a PR) brings in.
 *
 * Deletions are excluded by the `ACMRT` filter: a deleted file has nothing to
 * audit. Untracked files are included only for the working-tree selection,
 * because a PR and a commit cannot contain them.
 */
export function selectChangedFiles(selection: ChangedSelection): string[] {
  const { root } = selection
  if (selection.explicit) return normalizeAll(selection.explicit)
  if (selection.base) {
    return normalizeAll(gitOutput(root, ["diff", "--name-only", "--diff-filter=ACMRT", `${selection.base}...HEAD`]))
  }
  if (selection.staged) {
    return normalizeAll(gitOutput(root, ["diff", "--cached", "--name-only", "--diff-filter=ACMRT"]))
  }
  return normalizeAll(gitChangedFiles(root))
}

/** The portable CI entry point inside `root`, when the repository ships it. */
export function mergeGateScriptPath(root: string): string | undefined {
  const script = join(root, AUDIT_CI_SCRIPT)
  return existsSync(script) ? script : undefined
}

/**
 * Arguments for `scripts/audit-ci.ts`. Kept next to the gate itself so the
 * harness and the hook cannot drift from the CI invocation.
 */
export function mergeGateScriptArgs(input: {
  root: string
  mode?: MergeGateMode
  changed?: readonly string[]
  baselinePath?: string
  language?: string
}): string[] {
  const args = ["--root", input.root]
  if (input.mode === "full") args.push("--full")
  if (input.changed && input.changed.length > 0) args.push("--changed", normalizeAll(input.changed).join(","))
  if (input.baselinePath) args.push("--baseline", input.baselinePath)
  if (input.language) args.push("--language", input.language)
  return args
}

function toGateFinding(finding: AuditFinding, root: string): MergeGateFinding {
  return {
    id: finding.id,
    ruleId: finding.ruleId,
    severity: finding.severity,
    path: finding.path,
    line: finding.line,
    message: finding.message,
    repro: finding.repro.trim() || `nocowboy audit diff --root ${root} --changed=${finding.path}`,
  }
}

function cleanResult(
  mode: MergeGateMode,
  root: string,
  baseline: string,
  input: { changed: readonly string[]; reason: string },
): MergeGateResult {
  return {
    ok: true,
    outcome: "clean",
    exitCode: MERGE_GATE_EXIT_CLEAN,
    mode,
    root,
    changed: [...input.changed],
    audited: 0,
    uncoveredChanged: [],
    blockers: [],
    fixed: 0,
    hypothesis: 0,
    nonBlocking: 0,
    baseline,
    text: `scan merge gate (${mode}): PASS — ${input.reason}`,
  }
}

/**
 * Run the gate once. The workflow is the only detector invocation: this module
 * classifies its result and renders the actionable report, it does not rescan.
 */
export async function runMergeGate(options: MergeGateOptions): Promise<MergeGateResult> {
  const mode = options.mode ?? "diff"
  const root = options.root
  // The one tracked baseline for the whole workflow (graph rules + packs).
  const baseline = options.baselinePath ?? join(root, AUDIT_BASELINES.workflow)
  const changed =
    mode === "diff"
      ? selectChangedFiles({
          root,
          explicit: options.changed,
          ...(options.base ? { base: options.base } : {}),
          ...(options.staged ? { staged: options.staged } : {}),
        })
      : []
  // Two fast paths, both of which must avoid the workflow entirely: the scan
  // (language detection, graph build, clean-corpus precision) costs tens of
  // seconds, and pre-commit runs on every commit.
  //   1. nothing changed since the merge base;
  //   2. changed files exist but none is in audit scope (docs, data, config) —
  //      the common docs-only commit, where the index is never empty.
  if (mode === "diff" && changed.length === 0) {
    return cleanResult(mode, root, baseline, {
      changed: [],
      reason: "nothing changed since the merge base",
    })
  }
  if (mode === "diff" && !changed.some((path) => isAuditScopePath(path))) {
    return cleanResult(mode, root, baseline, {
      changed,
      reason: `no changed file is in audit scope — ${changed.length} file(s) changed, none auditable`,
    })
  }

  const workflow = await (options.runWorkflow ?? runAuditWorkflow)({
    root,
    mode,
    ...(mode === "diff" ? { changed } : {}),
    ...(options.language ? { language: options.language } : {}),
    // A merge blocks on errors; a warning is reported (belowThreshold) and
    // never forces a baseline acceptance of a real defect.
    blockingSeverity: "error",
    ...(options.baselinePath ? { baselinePath: options.baselinePath } : {}),
    cachePath:
      options.cachePath === undefined ? join(root, AUDIT_WORKFLOW_CACHE_PATH) : options.cachePath,
    // The gate is a read-only judgement: it must not record seen state or
    // accept anything into a baseline.
    seenPath: null,
    ...(mode === "diff" ? { failOnUncoveredChanged: true } : {}),
  })

  const blockers = workflow.ratchet.blockers.map((finding) => toGateFinding(finding, root))
  const incomplete = workflow.incomplete
  const exitCode =
    blockers.length > 0
      ? MERGE_GATE_EXIT_FINDINGS
      : incomplete
        ? MERGE_GATE_EXIT_INCOMPLETE
        : MERGE_GATE_EXIT_CLEAN
  const outcome: MergeGateOutcome = blockers.length > 0 ? "findings" : incomplete ? "incomplete" : "clean"
  const result: MergeGateResult = {
    ok: exitCode === MERGE_GATE_EXIT_CLEAN,
    outcome,
    exitCode,
    mode,
    root,
    changed,
    audited: workflow.targets.length,
    uncoveredChanged: workflow.uncoveredChanged,
    blockers,
    fixed: workflow.ratchet.comparison.fixed.length,
    hypothesis: workflow.ratchet.hypothesis.length,
    nonBlocking: workflow.ratchet.belowThreshold.length,
    baseline,
    text: "",
  }
  return { ...result, text: renderMergeGateReport(result) }
}

function verdictLine(result: MergeGateResult): string {
  if (result.outcome === "clean") {
    const scope =
      result.mode === "full"
        ? `${result.audited} file(s)`
        : `${result.changed.length} changed file(s), ${result.audited} audited with their graph zone`
    return `scan merge gate (${result.mode}): PASS — ${scope}, no new confirmed finding`
  }
  if (result.outcome === "findings") {
    return `scan merge gate (${result.mode}): FAIL — ${result.blockers.length} new confirmed finding(s) block the merge`
  }
  const files = result.uncoveredChanged.length
  return `scan merge gate (${result.mode}): INCOMPLETE — ${files} changed file(s) could not be examined; a merge cannot proceed on a partial audit`
}

/** Actionable report: every blocker carries file:line, rule, severity and repro. */
export function renderMergeGateReport(result: MergeGateResult): string {
  const lines = [verdictLine(result)]
  if (result.blockers.length > 0) {
    lines.push("", "blocking findings:")
    for (const finding of result.blockers) {
      lines.push(`  ${finding.path}:${finding.line}  ${finding.severity.toUpperCase()}  ${finding.ruleId}`)
      lines.push(`    ${finding.message}`)
      lines.push(`    repro: ${finding.repro}`)
      lines.push(`    id: ${finding.id}`)
    }
  }
  if (result.uncoveredChanged.length > 0) {
    lines.push("", "changed files that were not examined:")
    for (const file of result.uncoveredChanged) lines.push(`  ${file}`)
    lines.push("    reason: no audit rule covers this file's language (see `nocowboy audit rules`)")
  }
  const extras: string[] = []
  if (result.hypothesis > 0) extras.push(`${result.hypothesis} hypothesis (not blocking)`)
  if (result.nonBlocking > 0) extras.push(`${result.nonBlocking} confirmed below the gate`)
  if (result.fixed > 0) extras.push(`${result.fixed} baseline entry(ies) fixed in scope`)
  if (extras.length > 0) {
    lines.push("", `also: ${extras.join(", ")}`)
  }
  lines.push(`baseline: ${result.baseline}`)
  if (result.outcome === "findings") {
    lines.push(
      "",
      "next: fix the findings above and re-run the gate. A deliberate acceptance is an explicit",
      "baseline update with a reason, owner and expiry (`nocowboy audit project-audit --update-baseline --reason ...`),",
      "reviewed like any other change — never a local edit of the baseline file.",
    )
  } else if (result.outcome === "incomplete") {
    lines.push(
      "",
      "next: add a rule/pack for the language, or narrow the change. The gate refuses to pass",
      "code it could not inspect; a silently clean partial audit is the failure it exists to prevent.",
    )
  }
  return lines.join("\n")
}
