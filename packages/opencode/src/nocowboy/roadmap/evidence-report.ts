// The human feature report, built from the machine-readable merge proof.
//
// `docs/features/<id>.md` used to be generated from `roadmap.json` and ended
// with "File existence: not tracked" — a placeholder that told a reader nothing
// about what the feature does. The merge proof (`merge-artifact`) records what
// a reader needs: the reviewer's verdict, the acceptance-criteria evidence, the
// exact verify commands with exit codes, and the commit and tree the merge
// produced. This module turns that proof into the feature report; it reads the
// artifact and never edits its schema.
//
// Trust boundary, in two tiers:
//
//   - a complete v2 proof          → a `complete` report;
//   - a v1 (merge-only) or partial → an `incomplete` report that renders ONLY
//     what the proof recorded and states every missing section under
//     "Proof status", risks and unchecked zones. A verdict or an AC string is
//     never invented;
//   - missing, malformed or a proof naming another feature → no report at all.
//
// Determinism: the date is `--date` or the proven commit's date; the changed
// files come from that commit and its parent; every list has a stable order
// (artifact order for review data, codepoint order for paths). The same proof
// and the same date produce the same markdown and the same JSON sidecar.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"
import {
  MERGE_ARTIFACT_VERSION,
  isAcEvidence,
  isDomainCheck,
  isIdentity,
  isVerifyCommandResult,
  mergeArtifactPath,
  mergeArtifactRelativePath,
  readMergeArtifact,
  requiredDomainChecks,
  type AcEvidence,
  type DomainCheck,
  type MergeArtifact,
  type MergeArtifactCheck,
  type ReviewerIdentity,
  type VerifyCommandResult,
} from "./merge-artifact"
import { defaultGitText, renderMarkdownDocument, renderMarkdownTable, resolveReportDate } from "../audit/release-report"

/** Directory, relative to the repository root, where feature reports live. */
const FEATURE_REPORT_DIR = "docs/features"

/** Version of the JSON sidecar shape. Independent of the proof's version. */
export const EVIDENCE_REPORT_VERSION = 1

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * The phrase the generated page carries in its ownership note. It is also the
 * grep pattern for the `type: file` companion directive: a page that exists but
 * carries no note fails audit #2. Ownership is decided structurally by
 * `isHandWrittenFeaturePage`, never by finding this phrase in the body.
 */
export const FEATURE_DOC_MARKER = "Generated from docs/roadmap.json"

/** The exact blockquote note a generated page carries directly under its title. */
function generatedNote(incomplete: boolean): string {
  return incomplete
    ? `${FEATURE_DOC_MARKER} and an INCOMPLETE merge proof. This page is not evidence that the item was reviewed or merged.`
    : `${FEATURE_DOC_MARKER} and the merge proof. Do not edit manually.`
}

/**
 * The single ownership rule for `docs/features/<id>.md`, shared by the report
 * writer and the roadmap fallback.
 *
 * A generated page is exactly: `# title`, a blank line, then the generated note
 * as a blockquote — the shape `renderMarkdownDocument` emits before any section.
 * A hand-written ticket is preserved even when it quotes the marker in prose,
 * inline code or an example block (a page about this generator inevitably
 * does). An empty page is not a ticket, so the generator repairs it.
 */
export function isHandWrittenFeaturePage(markdown: string): boolean {
  if (markdown.trim().length === 0) return false
  const lines = markdown.split("\n")
  if (!(lines[0] ?? "").startsWith("# ")) return true
  let index = 1
  while (index < lines.length && (lines[index] ?? "").trim() === "") index += 1
  const first = (lines[index] ?? "").trimEnd()
  const owned = new Set<string>([
    `> ${generatedNote(false)}`,
    `> ${generatedNote(true)}`,
    // Exact first-blockquote notes emitted by earlier versions of the
    // generator. Recognising them is what lets an explicit run migrate the old
    // "File existence: not tracked" pages instead of treating them as tickets.
    "> Generated from docs/roadmap.json — part of NoCowboy verification system.",
    "> Generated from docs/roadmap.json — part of the NoCowboy verification system.",
  ])
  return !owned.has(first)
}

export type EvidenceReportStatus = "complete" | "incomplete"

/** One path in the merge commit's diff against its parent. */
export interface EvidenceChangedFile {
  path: string
  /** `A`, `M`, `D`, `T` — the status git reports for the path. */
  status: string
  /** `null` for a binary file, where git reports `-` instead of a count. */
  added: number | null
  deleted: number | null
}

/** Everything the markdown report renders; also the JSON sidecar. */
export interface EvidenceReportData {
  version: typeof EVIDENCE_REPORT_VERSION
  status: EvidenceReportStatus
  /** Non-empty exactly when `status` is `incomplete`. */
  incomplete_reasons: string[]
  feature: string
  title?: string
  /** `YYYY-MM-DD`; from `--date` or the proven commit's date. */
  date: string
  /** Repo-relative proof path this report was built from. */
  proof: string
  branch?: string
  commit?: string
  tree?: string
  /** The tree the reviewer read; equal to `tree` only in a complete proof. */
  reviewed_tree?: string
  verdict?: "APPROVED" | "REJECTED"
  reviewer?: ReviewerIdentity
  author?: ReviewerIdentity
  reviewed_at?: string
  changed_files: EvidenceChangedFile[]
  diffstat: { files: number; added: number; deleted: number; binary: number }
  verify?: { tree: string; commands: VerifyCommandResult[] }
  ac: AcEvidence[]
  checks: DomainCheck[]
  merge_checks: MergeArtifactCheck[]
  required_checks: Array<{ id: string; reason: string }>
  risks: string[]
  rollback: string[]
  unchecked: string[]
}

export interface EvidenceReportOptions {
  root: string
  id: string
  /** Human title from the roadmap row; never `notes`. */
  title?: string
  /** Deterministic generation date; defaults to the proven commit's date. */
  date?: string
  /** Write the markdown and the JSON sidecar; defaults to true. */
  write?: boolean
  /** Markdown path override; defaults to `docs/features/<id>.md`. */
  output?: string
}

export type EvidenceReportResult =
  | {
      ok: true
      data: EvidenceReportData
      markdown: string
      json: string
      /** Absolute path of the written markdown. */
      path: string
      /** Absolute path of the written JSON sidecar. */
      sidecar: string
    }
  | { ok: false; error: string }

/** Repo-relative path of a feature's report. */
export function reportRelativePath(id: string): string {
  return `${FEATURE_REPORT_DIR}/${id}.md`
}

/** Repo-relative path of a feature's JSON sidecar. */
export function reportSidecarRelativePath(id: string): string {
  return `${FEATURE_REPORT_DIR}/${id}.json`
}

/** Feature ids become a file name; refuse anything that could escape the dir. */
function isSafeID(id: string): boolean {
  if (!id || id !== id.trim()) return false
  if (id === "." || id === ".." || id.includes("..")) return false
  return !id.includes("/") && !id.includes("\\")
}

/** The `verify` entry that makes audit #2 fail when the report is missing. */
export function reportVerifyDirective(id: string): { type: "file"; path: string } {
  return { type: "file", path: reportRelativePath(id) }
}

/**
 * `type: file` proves existence only, so an empty page would still pass. This
 * companion grep fails when the generated marker is absent — i.e. the file
 * exists but carries no report.
 */
export function reportContentVerifyDirective(id: string): { type: "grep"; path: string; pattern: string } {
  return { type: "grep", path: reportRelativePath(id), pattern: FEATURE_DOC_MARKER }
}

/** Both directives audit #2 needs: existence and non-emptiness. */
export function reportVerifyDirectives(id: string): Array<{ type: string; path: string; pattern?: string }> {
  return [reportVerifyDirective(id), reportContentVerifyDirective(id)]
}

/**
 * Register the report in the feature's verify list. Returns true when at least
 * one directive was added, false when both were already present or the id is
 * unsafe.
 */
export function ensureReportVerify(feature: { id?: unknown; verify?: unknown }): boolean {
  const id = typeof feature.id === "string" ? feature.id : ""
  if (!isSafeID(id)) return false
  const existing: unknown[] = Array.isArray(feature.verify) ? feature.verify : []
  let added = false
  for (const directive of reportVerifyDirectives(id)) {
    const present = existing.some(
      (candidate) =>
        !!candidate &&
        typeof candidate === "object" &&
        (candidate as { type?: unknown }).type === directive.type &&
        (candidate as { path?: unknown }).path === directive.path &&
        (directive.type !== "grep" || (candidate as { pattern?: unknown }).pattern === directive.pattern),
    )
    if (!present) {
      existing.push(directive)
      added = true
    }
  }
  if (added) feature.verify = existing
  return added
}

// ── Proof loading ─────────────────────────────────────────────────────────
//
// A complete proof is loaded through `readMergeArtifact`, which is the
// authorization gate. A v1/partial proof is loaded without being trusted: the
// report renders what the file actually contains and marks it incomplete.

interface ProofView {
  status: EvidenceReportStatus
  reasons: string[]
  branch?: string
  commit?: string
  tree?: string
  reviewedTree?: string
  verdict?: "APPROVED" | "REJECTED"
  reviewer?: ReviewerIdentity
  author?: ReviewerIdentity
  reviewedAt?: string
  ac: AcEvidence[]
  checks: DomainCheck[]
  mergeChecks: MergeArtifactCheck[]
  verifyTree?: string
  commands: VerifyCommandResult[]
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined
}

function readVerdict(value: unknown): "APPROVED" | "REJECTED" | undefined {
  return value === "APPROVED" || value === "REJECTED" ? value : undefined
}

function readAc(value: unknown): AcEvidence[] {
  if (!Array.isArray(value)) return []
  return value.filter(isAcEvidence).map((entry) => ({ ...entry }))
}

function readChecks(value: unknown): DomainCheck[] {
  if (!Array.isArray(value)) return []
  return value.filter(isDomainCheck).map((entry) => ({ ...entry }))
}

function readMergeChecks(value: unknown): MergeArtifactCheck[] {
  if (!Array.isArray(value)) return []
  const checks: MergeArtifactCheck[] = []
  for (const entry of value) {
    const check = recordOf(entry)
    if (!check) continue
    const name = textOf(check.name)
    if (!name || typeof check.ok !== "boolean") continue
    const detail = textOf(check.detail)
    checks.push({ name, ok: check.ok, ...(detail ? { detail } : {}) })
  }
  return checks
}

function readCommands(value: unknown): VerifyCommandResult[] {
  if (!Array.isArray(value)) return []
  return value
    .filter(isVerifyCommandResult)
    .map((command) => ({ cmd: command.cmd, exit: command.exit, duration_ms: command.duration_ms }))
}

function completeView(artifact: MergeArtifact): ProofView {
  return {
    status: "complete",
    reasons: [],
    branch: artifact.merge.branch,
    commit: artifact.merge.merged_sha,
    tree: artifact.merge.tree,
    reviewedTree: artifact.review.reviewed_tree,
    verdict: artifact.review.verdict,
    reviewer: { ...artifact.review.reviewer },
    author: { ...artifact.review.author },
    reviewedAt: artifact.review.at,
    ac: artifact.review.ac.map((entry) => ({ ...entry })),
    checks: artifact.review.checks.map((entry) => ({ ...entry })),
    mergeChecks: artifact.merge.checks.map((check) => ({ ...check })),
    verifyTree: artifact.verify.tree,
    commands: artifact.verify.commands.map((command) => ({ ...command })),
  }
}

/** Read a proof that did NOT pass the chain gate; only recorded fields survive. */
function partialView(raw: Record<string, unknown>, reasons: string[]): ProofView {
  const merge = recordOf(raw.merge)
  const review = recordOf(raw.review)
  const verify = recordOf(raw.verify)
  const branch = textOf(raw.branch) ?? textOf(merge?.branch)
  const commit = textOf(raw.merged_sha) ?? textOf(merge?.merged_sha)
  const tree = textOf(raw.tree) ?? textOf(merge?.tree)
  const reviewedTree = textOf(review?.reviewed_tree)
  const verdict = readVerdict(review?.verdict)
  const reviewer = isIdentity(review?.reviewer) ? ({ ...review.reviewer } as ReviewerIdentity) : undefined
  const author = isIdentity(review?.author) ? ({ ...review.author } as ReviewerIdentity) : undefined
  const reviewedAt = textOf(review?.at)
  const verifyTree = textOf(verify?.tree)
  const mergeChecks = readMergeChecks(merge?.checks)
  return {
    status: "incomplete",
    reasons: [...reasons],
    ...(branch ? { branch } : {}),
    ...(commit ? { commit } : {}),
    ...(tree ? { tree } : {}),
    ...(reviewedTree ? { reviewedTree } : {}),
    ...(verdict ? { verdict } : {}),
    ...(reviewer ? { reviewer } : {}),
    ...(author ? { author } : {}),
    ...(reviewedAt ? { reviewedAt } : {}),
    ac: readAc(review?.ac),
    checks: readChecks(review?.checks),
    mergeChecks: mergeChecks.length > 0 ? mergeChecks : readMergeChecks(raw.checks),
    ...(verifyTree ? { verifyTree } : {}),
    commands: readCommands(verify?.commands),
  }
}

type LoadedProof = { ok: true; view: ProofView } | { ok: false; error: string }

function loadProof(root: string, id: string): LoadedProof {
  const file = mergeArtifactPath(root, id)
  if (!existsSync(file)) {
    return {
      ok: false,
      error: `no merge proof at ${mergeArtifactRelativePath(id)}; run worktree finish so the review, verify and merge are recorded`,
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, "utf-8"))
  } catch (error) {
    return {
      ok: false,
      error: `${mergeArtifactRelativePath(id)} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  const raw = recordOf(parsed)
  if (!raw) return { ok: false, error: `${mergeArtifactRelativePath(id)} is not a JSON object` }
  if (raw.feature !== id) {
    return {
      ok: false,
      error: `${mergeArtifactRelativePath(id)} proves ${JSON.stringify(raw.feature)}, not ${JSON.stringify(id)}`,
    }
  }

  const authorized = readMergeArtifact(root, id)
  if (authorized.ok && authorized.artifact.version === MERGE_ARTIFACT_VERSION) {
    return { ok: true, view: completeView(authorized.artifact) }
  }
  const reason = authorized.ok
    ? "the artifact is version 1 (merge-only): it records the merge but no review or verify section"
    : authorized.error
  return { ok: true, view: partialView(raw, [reason]) }
}

// ── Git-derived details ───────────────────────────────────────────────────

function git(root: string, args: readonly string[]): string | undefined {
  return defaultGitText(args, root)
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "")
}

/** Codepoint order: `localeCompare` depends on the host locale and would break byte-identity. */
function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function count(value: string | undefined): number | null {
  if (value === undefined || value === "-") return null
  const number = Number(value)
  return Number.isInteger(number) && number >= 0 ? number : null
}

/**
 * The feature's own diff: the proven commit against its parent. `finish`
 * commits a stage as one commit, so for a normal stage this is the whole
 * feature. The proof does not record the branch base; that limitation is
 * stated in the report's unchecked zones instead of being guessed.
 */
function collectChangedFiles(
  root: string,
  sha: string,
): { ok: true; files: EvidenceChangedFile[] } | { ok: false; error: string } {
  const parent = git(root, ["rev-parse", "--verify", "--quiet", `${sha}^`])
  if (!parent) {
    return {
      ok: false,
      error: `the proven commit ${sha.slice(0, 12)} and its parent are not in this repository; changed files cannot be derived`,
    }
  }
  const statuses = git(root, ["diff", "--name-status", "--no-renames", parent, sha])
  if (statuses === undefined) {
    return { ok: false, error: `cannot read the changed files of ${sha.slice(0, 12)}` }
  }
  const numbers = git(root, ["diff", "--numstat", "--no-renames", parent, sha])
  if (numbers === undefined) {
    return { ok: false, error: `cannot read the diffstat of ${sha.slice(0, 12)}` }
  }

  const counts = new Map<string, { added: number | null; deleted: number | null }>()
  for (const line of numbers.split("\n")) {
    if (!line.trim()) continue
    const [added, deleted, ...rest] = line.split("\t")
    const file = normalizePath(rest.join("\t"))
    if (!file) continue
    counts.set(file, { added: count(added), deleted: count(deleted) })
  }

  const files: EvidenceChangedFile[] = []
  for (const line of statuses.split("\n")) {
    if (!line.trim()) continue
    const [status, ...rest] = line.split("\t")
    const file = normalizePath(rest.join("\t"))
    if (!status || !file) continue
    const entry = counts.get(file) ?? { added: null, deleted: null }
    files.push({ path: file, status, ...entry })
  }
  files.sort((left, right) => comparePaths(left.path, right.path))
  return { ok: true, files }
}

function diffstat(files: readonly EvidenceChangedFile[]): EvidenceReportData["diffstat"] {
  let added = 0
  let deleted = 0
  let binary = 0
  for (const file of files) {
    if (file.added === null || file.deleted === null) binary += 1
    else {
      added += file.added
      deleted += file.deleted
    }
  }
  return { files: files.length, added, deleted, binary }
}

function commitDate(root: string, sha: string): string | undefined {
  const value = git(root, ["log", "-1", "--format=%cs", sha])
  return value && ISO_DATE.test(value) ? value : undefined
}

function short(sha: string): string {
  return sha.slice(0, 12)
}

// ── Derived narrative ─────────────────────────────────────────────────────

function risksOf(view: ProofView, required: ReturnType<typeof requiredDomainChecks>): string[] {
  const risks: string[] = []
  for (const reason of view.reasons) risks.push(`Proof incomplete: ${reason}`)
  for (const ac of view.ac) {
    if (ac.status === "n/a") risks.push(`Acceptance criterion \`${ac.id}\` is marked n/a: ${ac.evidence}`)
  }
  for (const check of view.checks) {
    if (check.status === "n/a") risks.push(`Domain check \`${check.id}\` is marked n/a: ${check.evidence}`)
  }
  const recorded = new Set(view.checks.map((check) => check.id))
  for (const requirement of required) {
    if (!recorded.has(requirement.id)) {
      risks.push(
        `The review records no \`${requirement.id}\` check although the changed paths require one: ${requirement.reason}`,
      )
    }
  }
  if (view.commit && view.tree) {
    risks.push(
      `The proof describes tree \`${short(view.tree)}\`; commits after \`${short(view.commit)}\` are outside this report.`,
    )
  } else {
    risks.push("The proof records no merge commit, so the content this report describes is unknown.")
  }
  if (view.commands.length > 0) {
    risks.push("The verify commands were recorded by `finish`; this report cites their exit codes and does not re-run them.")
  } else {
    risks.push("No verify command is recorded, so nothing here proves the tree built or the tests passed.")
  }
  return risks
}

/** Explicit unchecked zones: what a reader must not assume this report covered. */
function uncheckedOf(view: ProofView, required: ReturnType<typeof requiredDomainChecks>): string[] {
  const unchecked: string[] = []
  if (view.status === "incomplete") {
    unchecked.push("Provenance: the merge proof is incomplete (see Proof status); this page is not evidence that the item was reviewed or merged.")
  }
  if (!view.verdict) unchecked.push("Reviewer verdict: the proof records none.")
  if (view.ac.length === 0) unchecked.push("Acceptance criteria: the proof records none.")
  if (!view.commit) unchecked.push("Changed files: the proof records no merge commit.")
  if (view.commands.length === 0) unchecked.push("Verify commands: the proof records none.")
  for (const ac of view.ac) {
    if (ac.status === "n/a") unchecked.push(`Acceptance criterion \`${ac.id}\`: ${ac.evidence}`)
  }
  for (const check of view.checks) {
    if (check.status === "n/a") unchecked.push(`Domain \`${check.id}\`: ${check.evidence}`)
  }
  const recorded = new Set(view.checks.map((check) => check.id))
  for (const requirement of required) {
    if (!recorded.has(requirement.id)) {
      unchecked.push(
        `Domain \`${requirement.id}\`: required by the changed paths (${requirement.reason}) but absent from the review`,
      )
    }
  }
  unchecked.push("Paths outside the Changed files table are not covered by this report.")
  unchecked.push(
    "Changed files are the proven commit against its parent. `finish` commits a stage as one commit; a branch that carried commits of its own before that would report only the final one, because the proof does not record the branch base.",
  )
  unchecked.push("Runtime behaviour that the verify commands above do not exercise is not covered.")
  unchecked.push("Production telemetry, load behaviour and user-facing rendering are outside a static merge proof.")
  return unchecked
}

function rollbackOf(view: ProofView): string[] {
  const sha = view.commit
  if (!sha) return ["The proof records no merge commit; no rollback command can be derived."]
  return [
    `\`git revert --no-edit ${sha}\` — records the inverse as a new commit. Later commits that touched the same files can conflict; resolve them forward and never force-push the trunk.`,
    `\`git diff ${sha}^ ${sha} > .rollback/${sha.slice(0, 12)}.patch && git apply -R .rollback/${sha.slice(0, 12)}.patch\` — inspect the inverse in an uncommitted tree before deciding.`,
    `Branch \`${view.branch ?? "task/<id>"}\` was deleted after the merge; re-create it from \`${sha}\` to rework the change.`,
  ]
}

// ── Rendering ─────────────────────────────────────────────────────────────

function verdictLine(data: EvidenceReportData): string {
  if (!data.verdict) return "- Verdict: **not recorded** by the proof."
  const reviewer = data.reviewer ? ` by \`${data.reviewer.agent}\` (\`${data.reviewer.model}\`)` : ""
  const author = data.author ? `; author \`${data.author.agent}\` (\`${data.author.model}\`)` : ""
  return `- Verdict: **${data.verdict}**${reviewer}${author}`
}

/** Pure renderer: the same data always produces the same markdown. */
export function renderFeatureEvidenceReport(data: EvidenceReportData): string {
  const title = data.title ? `${data.feature} — ${data.title}` : `${data.feature} — feature evidence report`
  const acPass = data.ac.filter((entry) => entry.status === "pass").length
  const acNa = data.ac.filter((entry) => entry.status === "n/a").length
  const commandCount = data.verify?.commands.length ?? 0
  const verifyPass = data.verify?.commands.filter((command) => command.exit === 0).length ?? 0
  const binary = data.diffstat.binary > 0 ? `, ${data.diffstat.binary} binary` : ""
  const note = generatedNote(data.status === "incomplete")

  const sections: Array<{ heading: string; lines: string[] }> = []
  if (data.status === "incomplete") {
    sections.push({
      heading: "Proof status",
      lines: [
        "**INCOMPLETE** — the proof cannot back a completed-feature report:",
        "",
        ...data.incomplete_reasons.map((reason) => `- ${reason}`),
      ],
    })
  }
  sections.push(
    {
      heading: "Summary",
      lines: [
        verdictLine(data),
        `- Proof status: **${data.status === "complete" ? "complete" : "INCOMPLETE"}**`,
        `- Acceptance criteria: ${acPass} pass, ${acNa} n/a, ${data.ac.length} recorded`,
        `- Verify commands: ${commandCount === 0 ? "none recorded" : `${verifyPass}/${commandCount} exited 0`}`,
        `- Changed files: ${
          data.commit
            ? `${data.diffstat.files} file(s), +${data.diffstat.added} / -${data.diffstat.deleted}${binary}`
            : "unknown — the proof records no merge commit"
        }`,
        ...(data.reviewed_at ? [`- Reviewed at: ${data.reviewed_at}`] : []),
      ],
    },
    {
      heading: "Changed files",
      lines: data.commit
        ? [
            ...renderMarkdownTable(
              ["path", "status", "added", "deleted"],
              data.changed_files.map((file) => [
                `\`${file.path}\``,
                file.status,
                file.added === null ? "binary" : String(file.added),
                file.deleted === null ? "binary" : String(file.deleted),
              ]),
              ["left", "left", "right", "right"],
            ),
            "",
            `Diff of \`${data.commit}\` against its parent. Paths are sorted; renames are reported as a delete plus an add.`,
          ]
        : ["The proof records no merge commit; changed files cannot be derived."],
    },
    {
      heading: "Verify commands",
      lines:
        data.verify && data.verify.commands.length > 0
          ? [
              `Run by \`finish\` on tree \`${data.verify.tree}\`.`,
              "",
              ...renderMarkdownTable(
                ["command", "exit", "duration (ms)"],
                data.verify.commands.map((command) => [
                  `\`${command.cmd}\``,
                  String(command.exit),
                  String(command.duration_ms),
                ]),
                ["left", "right", "right"],
              ),
            ]
          : ["The proof records no verify commands."],
    },
    {
      heading: "Acceptance criteria",
      lines:
        data.ac.length > 0
          ? renderMarkdownTable(
              ["criterion", "status", "evidence"],
              data.ac.map((entry) => [`\`${entry.id}\``, entry.status, entry.evidence]),
              ["left", "left", "left"],
            )
          : ["The proof records no acceptance criteria."],
    },
    {
      heading: "Reviewer verdict",
      lines: [
        ...(data.verdict
          ? [
              `- Verdict: **${data.verdict}**`,
              ...(data.reviewer
                ? [`- Reviewer: \`${data.reviewer.agent}\` on \`${data.reviewer.model}\``]
                : ["- Reviewer: not recorded"]),
              ...(data.author ? [`- Author: \`${data.author.agent}\` on \`${data.author.model}\``] : []),
              ...(data.reviewed_tree ? [`- Reviewed tree: \`${data.reviewed_tree}\``] : []),
              ...(data.reviewed_at ? [`- Reviewed at: ${data.reviewed_at}`] : []),
            ]
          : ["- The proof records no reviewer verdict."]),
        "",
        "Domain checks recorded by the reviewer:",
        "",
        ...(data.checks.length === 0
          ? ["- The review recorded no domain checks."]
          : renderMarkdownTable(
              ["check", "status", "evidence"],
              data.checks.map((check) => [`\`${check.id}\``, check.status, check.evidence]),
              ["left", "left", "left"],
            )),
        ...(data.merge_checks.length > 0
          ? [
              "",
              "Merge checks recorded by `finish`:",
              "",
              ...renderMarkdownTable(
                ["check", "ok", "detail"],
                data.merge_checks.map((check) => [
                  `\`${check.name}\``,
                  check.ok ? "yes" : "no",
                  check.detail ?? "",
                ]),
                ["left", "left", "left"],
              ),
            ]
          : []),
        "",
        `Required by the changed paths: ${
          data.required_checks.length === 0
            ? "no domain-specific check"
            : data.required_checks.map((check) => `\`${check.id}\``).join(", ")
        }.`,
      ],
    },
    {
      heading: "Risks",
      lines: data.risks.map((risk) => `- ${risk}`),
    },
    {
      heading: "Rollback",
      lines: data.rollback.map((step) => `- ${step}`),
    },
    {
      heading: "Unchecked zones",
      lines: data.unchecked.map((zone) => `- ${zone}`),
    },
  )

  return renderMarkdownDocument({
    title: `# ${title}`,
    note,
    meta: [
      `- **Feature:** \`${data.feature}\``,
      `- **Date:** ${data.date}`,
      `- **Proof:** \`${data.proof}\``,
      `- **Proof status:** **${data.status}**`,
      ...(data.commit
        ? [`- **Merge:** \`${data.commit}\` — branch \`${data.branch ?? "unknown"}\`, tree \`${data.tree ?? "unknown"}\``]
        : []),
      `- **Reproduce:** \`bun run scripts/generate-feature-docs.ts --feature ${data.feature} --date ${data.date}\``,
    ],
    sections,
  })
}

function writeAtomic(file: string, content: string): { ok: true } | { ok: false; error: string } {
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, content, "utf-8")
    renameSync(tmp, file)
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, error: `could not write ${path.basename(file)}: ${message}` }
  }
}

function resolveDate(root: string, view: ProofView, explicit: string | undefined): { ok: true; date: string } | { ok: false; error: string } {
  try {
    if (explicit !== undefined) return { ok: true, date: resolveReportDate(root, explicit) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  if (!view.commit) {
    return { ok: false, error: "the proof records no merge commit; pass --date to date the report deterministically" }
  }
  const date = commitDate(root, view.commit)
  if (!date) {
    return {
      ok: false,
      error: `cannot determine the commit date of ${short(view.commit)}; pass --date to date the report deterministically`,
    }
  }
  return { ok: true, date }
}

/**
 * Build (and by default write) one feature's report from its merge proof.
 *
 * A complete proof yields a `complete` report; a v1 or partial proof yields an
 * `incomplete` report that renders only recorded fields. A missing, malformed
 * or foreign proof returns `{ ok: false }` and writes nothing.
 */
export function buildFeatureEvidenceReport(options: EvidenceReportOptions): EvidenceReportResult {
  const { root, id } = options
  if (!isSafeID(id)) return { ok: false, error: `invalid feature id: ${JSON.stringify(id)}` }

  const loaded = loadProof(root, id)
  if (!loaded.ok) return { ok: false, error: loaded.error }
  const view = loaded.view

  const date = resolveDate(root, view, options.date)
  if (!date.ok) return { ok: false, error: date.error }

  const reasons = [...view.reasons]
  let files: EvidenceChangedFile[] = []
  if (view.commit) {
    const changed = collectChangedFiles(root, view.commit)
    if (changed.ok) files = changed.files
    else reasons.push(changed.error)
  }
  const status: EvidenceReportStatus = reasons.length === 0 ? "complete" : "incomplete"
  const explained: ProofView = { ...view, status, reasons }
  const required = requiredDomainChecks(files.map((file) => file.path))

  const data: EvidenceReportData = {
    version: EVIDENCE_REPORT_VERSION,
    status,
    incomplete_reasons: reasons,
    feature: id,
    ...(options.title ? { title: options.title } : {}),
    date: date.date,
    proof: mergeArtifactRelativePath(id),
    ...(view.branch ? { branch: view.branch } : {}),
    ...(view.commit ? { commit: view.commit } : {}),
    ...(view.tree ? { tree: view.tree } : {}),
    ...(view.reviewedTree ? { reviewed_tree: view.reviewedTree } : {}),
    ...(view.verdict ? { verdict: view.verdict } : {}),
    ...(view.reviewer ? { reviewer: { ...view.reviewer } } : {}),
    ...(view.author ? { author: { ...view.author } } : {}),
    ...(view.reviewedAt ? { reviewed_at: view.reviewedAt } : {}),
    changed_files: files,
    diffstat: diffstat(files),
    ...(view.commands.length > 0 && view.verifyTree
      ? { verify: { tree: view.verifyTree, commands: view.commands.map((command) => ({ ...command })) } }
      : {}),
    ac: view.ac.map((entry) => ({ ...entry })),
    checks: view.checks.map((entry) => ({ ...entry })),
    merge_checks: view.mergeChecks.map((check) => ({ ...check })),
    required_checks: required.map((entry) => ({ id: entry.id, reason: entry.reason })),
    risks: risksOf(explained, required),
    rollback: rollbackOf(explained),
    unchecked: uncheckedOf(explained, required),
  }

  const markdown = renderFeatureEvidenceReport(data)
  const json = JSON.stringify(data, null, 2) + "\n"
  const markdownPath = options.output ?? path.join(root, reportRelativePath(id))
  const sidecarPath = markdownPath.replace(/\.md$/i, ".json")

  if (options.write !== false) {
    const wroteMarkdown = writeAtomic(markdownPath, markdown)
    if (!wroteMarkdown.ok) return { ok: false, error: wroteMarkdown.error }
    const wroteSidecar = writeAtomic(sidecarPath, json)
    if (!wroteSidecar.ok) return { ok: false, error: wroteSidecar.error }
  }

  return { ok: true, data, markdown, json, path: markdownPath, sidecar: sidecarPath }
}

// ── Batch generation used by both doc scripts ─────────────────────────────

/** A roadmap row the report writer needs; never its `notes`. */
export interface FeatureReportSubject {
  id?: unknown
  title?: unknown
  verify?: unknown
}

export interface FeatureReportSummary {
  /** Repo-relative markdown paths that were built. */
  written: string[]
  /** Subset of `written` that carries an INCOMPLETE proof. */
  writtenIncomplete: string[]
  /** Features whose proof cannot back a report at all, with the reason. */
  unsupported: Array<{ id: string; reason: string }>
  /** v1/partial proofs skipped because only complete reports were requested. */
  incomplete: Array<{ id: string; reason: string }>
  /** Features left alone because a hand-written page already exists. */
  blocked: Array<{ id: string; reason: string }>
  /** Features that gained the `type: file` verify directive. */
  verifyAdded: string[]
}

/**
 * Build a report for every subject with a readable proof.
 *
 * `includeIncomplete` decides what happens to a v1/partial proof: the explicit
 * `generate-feature-docs` run writes the marked incomplete page, while the
 * automatic `generate-docs` path keeps the tree stable and skips it. A missing
 * proof is never turned into a page here.
 */
export function writeFeatureReports(
  root: string,
  features: ReadonlyArray<FeatureReportSubject>,
  options: { date?: string; updateVerify?: boolean; preserveHandWritten?: boolean; includeIncomplete?: boolean } = {},
): FeatureReportSummary {
  const summary: FeatureReportSummary = {
    written: [],
    writtenIncomplete: [],
    unsupported: [],
    incomplete: [],
    blocked: [],
    verifyAdded: [],
  }
  const preserve = options.preserveHandWritten !== false
  for (const feature of features) {
    const id = typeof feature.id === "string" ? feature.id : ""
    if (!isSafeID(id)) continue
    if (preserve) {
      const existing = path.join(root, reportRelativePath(id))
      if (existsSync(existing) && isHandWrittenFeaturePage(readFileSync(existing, "utf-8"))) {
        summary.blocked.push({ id, reason: `a hand-written page exists at ${reportRelativePath(id)}` })
        continue
      }
    }
    const title = typeof feature.title === "string" && feature.title.trim() ? feature.title.trim() : undefined
    const result = buildFeatureEvidenceReport({
      root,
      id,
      ...(title ? { title } : {}),
      ...(options.date ? { date: options.date } : {}),
      write: false,
    })
    if (!result.ok) {
      summary.unsupported.push({ id, reason: result.error })
      continue
    }
    if (result.data.status === "incomplete" && options.includeIncomplete !== true) {
      summary.incomplete.push({ id, reason: result.data.incomplete_reasons.join("; ") })
      continue
    }
    const wroteMarkdown = writeAtomic(result.path, result.markdown)
    if (!wroteMarkdown.ok) {
      summary.unsupported.push({ id, reason: wroteMarkdown.error })
      continue
    }
    const wroteSidecar = writeAtomic(result.sidecar, result.json)
    if (!wroteSidecar.ok) {
      summary.unsupported.push({ id, reason: wroteSidecar.error })
      continue
    }
    summary.written.push(reportRelativePath(id))
    if (result.data.status === "incomplete") summary.writtenIncomplete.push(reportRelativePath(id))
    if (options.updateVerify && ensureReportVerify(feature)) summary.verifyAdded.push(id)
  }
  return summary
}
