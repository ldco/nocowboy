// The merge proof — ONE artifact per roadmap item, version 2.
//
// Version 1 proved only that a fast-forward merge landed the branch (head/tree).
// It said nothing about who reviewed the work, what evidence covered the
// acceptance criteria, or whether the item's own verify directives ran on the
// tree that actually merged. The result was a merge nobody approved and a
// `merged` status backed by a commit hash alone.
//
// Version 2 keeps the same file (`docs/attestations/merge-audits/<id>.json`) and
// turns it into a three-section chain:
//
//   review  — written by the reviewer-only `review_verdict` tool: verdict,
//             reviewer/author models (must differ), reviewed tree, AC evidence
//             and a domain checklist derived from the changed paths.
//   verify  — written by `finish` after the rebase: the exact commands that ran
//             on the rebased tree and their exit codes.
//   merge   — written by `finish` after the fast-forward merge and merge-gate.
//
// The chain is only valid when `review.reviewed_tree === verify.tree ===
// merge.tree`: every step must describe the same content. A stale review, a
// red verify, a self-review or a missing section is not a weaker proof — it is
// no proof at all.
//
// The reviewer writes the review section through this module; the review and
// verify staging live under `.nocowboy/worktrees/.sessions/` (git-excluded) so
// they never change the tree they describe. `finish` composes the final artifact
// only after the merge, so the reviewed/verified tree is never polluted by the
// proof file itself.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import type { DockerProfile, NetworkPolicy, SandboxMode, SandboxWaiver } from "@/nocowboy/sandbox/policy"

/** Directory, relative to the repository root, where proofs are recorded. */
const MERGE_ARTIFACT_DIR = "docs/attestations/merge-audits"
/** Bump when the artifact shape changes in an incompatible way. */
export const MERGE_ARTIFACT_VERSION = 2

/** Staging version for the review/verify sections before the merge composes them. */
const PROOF_STAGING_VERSION = 1

export interface MergeArtifactCheck {
  name: string
  ok: boolean
  detail?: string
}

type EvidenceStatus = "pass" | "fail" | "n/a"

export interface AcEvidence {
  id: string
  status: EvidenceStatus
  /** Why this status holds. Required for every entry — a bare `pass` is not evidence. */
  evidence: string
}

export interface DomainCheck {
  id: string
  status: EvidenceStatus
  evidence: string
}

export interface ReviewerIdentity {
  agent: string
  model: string
}

/** The reviewer's structured verdict. Written only through `review_verdict`. */
export interface ReviewSection {
  verdict: "APPROVED" | "REJECTED"
  reviewer: ReviewerIdentity
  author: ReviewerIdentity
  /** Tree the reviewer actually read; must equal the merge tree. */
  reviewed_tree: string
  ac: AcEvidence[]
  checks: DomainCheck[]
  at: string
}

export interface VerifyCommandResult {
  cmd: string
  exit: number
  duration_ms: number
}

/** The feature's own verify directives, run once on the rebased tree. */
export interface VerifySection {
  tree: string
  commands: VerifyCommandResult[]
  at: string
  source: "finish"
}

/** The audited fast-forward merge. */
interface MergeSection {
  branch: string
  merged_sha: string
  /** Trunk HEAD immediately after the merge. */
  head: string
  tree: string
  at: string
  checks: MergeArtifactCheck[]
}

/**
 * The execution-isolation profile applied to the worker that produced the
 * merge. `mode` says whether execution was isolated (`git` = files only,
 * `docker` = container, `off` = human waiver), `network` the egress policy and
 * `env_scrubbed` the production/cloud variables removed from the worker.
 */
export interface SandboxSection {
  mode: SandboxMode
  network: NetworkPolicy
  env_scrubbed: string[]
  docker?: DockerProfile
  waiver?: SandboxWaiver
  applied_by: "start" | "finish"
  at: string
}

export interface MergeArtifact {
  version: typeof MERGE_ARTIFACT_VERSION
  feature: string
  review: ReviewSection
  verify: VerifySection
  merge: MergeSection
  sandbox?: SandboxSection
}

/**
 * Version 1 proved only the merge itself: head/tree + the audit checks. It has
 * no review or verify section. Existing history was merged under it, so audit
 * #2 (history mode) must keep accepting it — but it can NEVER authorize a new
 * transition. That is the migration rule: v1 is read-only history, v2 is the
 * only proof a future `merged` write accepts.
 */
interface LegacyMergeArtifactV1 {
  version: 1
  feature: string
  branch: string
  merged_sha: string
  head: string
  tree: string
  at: string
  source: "finish" | "reconcile"
  checks: MergeArtifactCheck[]
}

type AnyMergeArtifact = MergeArtifact | LegacyMergeArtifactV1

type WriteResult = { ok: true; path: string } | { ok: false; error: string }
type ReadResult = { ok: true; artifact: AnyMergeArtifact } | { ok: false; error: string }

type SectionResult<T> = { ok: true; section: T } | { ok: false; error: string }

/** Feature ids become a file name; refuse anything that could escape the dir. */
function safeFeatureID(id: string): boolean {
  if (!id || id !== id.trim()) return false
  if (id === "." || id === ".." || id.includes("..")) return false
  return !id.includes("/") && !id.includes("\\")
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

/** Absolute path of the proof file for one feature. */
export function mergeArtifactPath(root: string, id: string): string {
  return path.join(root, MERGE_ARTIFACT_DIR, `${id}.json`)
}

/** Repo-relative path, for the metadata commit's `git add`. */
export function mergeArtifactRelativePath(id: string): string {
  return `${MERGE_ARTIFACT_DIR}/${id}.json`
}

/** Git-excluded staging directory: review/verify sections before the merge. */
function stagingDir(root: string): string {
  return path.join(root, ".nocowboy", "worktrees", ".sessions")
}

/** Staging file for one item's review and verify sections. */
export function proofStagingPath(root: string, id: string): string {
  return path.join(stagingDir(root), `${id}.proof.json`)
}

interface ProofStaging {
  version: typeof PROOF_STAGING_VERSION
  feature: string
  review?: ReviewSection
  verify?: VerifySection
}

function isCheckValue(value: unknown): value is MergeArtifactCheck {
  if (!value || typeof value !== "object") return false
  const check = value as MergeArtifactCheck
  return nonEmpty(check.name) && typeof check.ok === "boolean"
}

function isEvidenceStatus(value: unknown): value is EvidenceStatus {
  return value === "pass" || value === "fail" || value === "n/a"
}

export function isAcEvidence(value: unknown): value is AcEvidence {
  if (!value || typeof value !== "object") return false
  const entry = value as AcEvidence
  return nonEmpty(entry.id) && isEvidenceStatus(entry.status) && nonEmpty(entry.evidence)
}

export function isDomainCheck(value: unknown): value is DomainCheck {
  if (!value || typeof value !== "object") return false
  const entry = value as DomainCheck
  return nonEmpty(entry.id) && isEvidenceStatus(entry.status) && nonEmpty(entry.evidence)
}

export function isIdentity(value: unknown): value is ReviewerIdentity {
  if (!value || typeof value !== "object") return false
  const identity = value as ReviewerIdentity
  return nonEmpty(identity.agent) && nonEmpty(identity.model)
}

function isReviewShape(value: unknown): value is ReviewSection {
  if (!value || typeof value !== "object") return false
  const review = value as ReviewSection
  if (review.verdict !== "APPROVED" && review.verdict !== "REJECTED") return false
  if (!isIdentity(review.reviewer) || !isIdentity(review.author)) return false
  if (!nonEmpty(review.reviewed_tree) || !nonEmpty(review.at)) return false
  if (!Array.isArray(review.ac) || !review.ac.every(isAcEvidence)) return false
  if (!Array.isArray(review.checks) || !review.checks.every(isDomainCheck)) return false
  return true
}

/** One recorded verify command and its verdict, shared by every reader. */
export function isVerifyCommandResult(value: unknown): value is VerifyCommandResult {
  if (!value || typeof value !== "object") return false
  const command = value as VerifyCommandResult
  return (
    nonEmpty(command.cmd) &&
    Number.isInteger(command.exit) &&
    typeof command.duration_ms === "number" &&
    command.duration_ms >= 0
  )
}

function isVerifyShape(value: unknown): value is VerifySection {
  if (!value || typeof value !== "object") return false
  const verify = value as VerifySection
  if (!nonEmpty(verify.tree) || !nonEmpty(verify.at)) return false
  if (verify.source !== "finish") return false
  if (!Array.isArray(verify.commands) || verify.commands.length === 0) return false
  return verify.commands.every(isVerifyCommandResult)
}

function isSandboxShape(value: unknown): value is SandboxSection {
  if (!value || typeof value !== "object") return false
  const sandbox = value as Record<string, unknown>
  if (sandbox.mode !== "git" && sandbox.mode !== "docker" && sandbox.mode !== "off") return false
  const network = sandbox.network as Record<string, unknown> | undefined
  if (!network || network.mode !== "allowlist") return false
  if (!Array.isArray(network.allow) || !network.allow.every((host) => typeof host === "string")) return false
  if (!Array.isArray(sandbox.env_scrubbed) || !sandbox.env_scrubbed.every((name) => typeof name === "string")) return false
  if (sandbox.applied_by !== "start" && sandbox.applied_by !== "finish") return false
  if (!nonEmpty(sandbox.at)) return false
  if (sandbox.docker !== undefined && (!sandbox.docker || typeof sandbox.docker !== "object")) return false
  if (sandbox.waiver !== undefined) {
    if (!sandbox.waiver || typeof sandbox.waiver !== "object") return false
    const waiver = sandbox.waiver as Record<string, unknown>
    if (!["owner", "reason", "expires"].every((key) => nonEmpty(waiver[key]))) return false
  }
  if (sandbox.mode === "off" && sandbox.waiver === undefined) return false
  return true
}

function isMergeShape(value: unknown): value is MergeSection {
  if (!value || typeof value !== "object") return false
  const merge = value as MergeSection
  if (!nonEmpty(merge.merged_sha) || !nonEmpty(merge.head) || !nonEmpty(merge.tree) || !nonEmpty(merge.at)) return false
  if (typeof merge.branch !== "string") return false
  if (!Array.isArray(merge.checks) || merge.checks.length === 0) return false
  return merge.checks.every(isCheckValue) && merge.checks.every((check) => check.ok)
}

/**
 * The exact conditions an APPROVED review must satisfy, independent of where it
 * is read from. A REJECTED verdict, a self-review, an uncovered AC or a check
 * that did not pass is refused with a precise reason.
 */
export function validateReviewForApproval(review: ReviewSection): { ok: true } | { ok: false; error: string } {
  if (!isReviewShape(review)) return { ok: false, error: "the review section is malformed" }
  if (review.verdict !== "APPROVED") {
    return { ok: false, error: `the reviewer verdict is ${review.verdict}, not APPROVED` }
  }
  if (review.reviewer.model === review.author.model) {
    return {
      ok: false,
      error: `self-review refused: reviewer and author both run on "${review.reviewer.model}"`,
    }
  }
  if (review.reviewer.agent !== "reviewer") {
    return { ok: false, error: `the review section must be written by the reviewer agent, not "${review.reviewer.agent}"` }
  }
  if (review.ac.length === 0) {
    return { ok: false, error: "the review covers no acceptance criteria; an empty AC list is not evidence" }
  }
  for (const entry of review.ac) {
    if (entry.status === "fail") {
      return { ok: false, error: `acceptance criterion "${entry.id}" failed: ${entry.evidence}` }
    }
  }
  // An APPROVED verdict needs at least one criterion that actually passed.
  // A list of n/a statements records what the reviewer did NOT verify; it is
  // not evidence that the work meets anything.
  if (!review.ac.some((entry) => entry.status === "pass")) {
    return {
      ok: false,
      error: "no acceptance criterion is marked pass; n/a statements are not evidence for an APPROVED verdict",
    }
  }
  for (const check of review.checks) {
    if (check.status === "fail") {
      return { ok: false, error: `domain check "${check.id}" failed: ${check.evidence}` }
    }
  }
  return { ok: true }
}

function validateVerifyForMerge(verify: VerifySection): { ok: true } | { ok: false; error: string } {
  if (!isVerifyShape(verify)) return { ok: false, error: "the verify section is malformed or empty" }
  const failed = verify.commands.find((command) => command.exit !== 0)
  if (failed) return { ok: false, error: `verify command "${failed.cmd}" exited ${failed.exit}` }
  return { ok: true }
}

/**
 * The proof chain: all three sections present, the review APPROVED, and every
 * section describing the SAME tree. A section for a different tree is stale,
 * not partial proof.
 */
export function validateArtifactProof(artifact: MergeArtifact): { ok: true } | { ok: false; error: string } {
  if (!artifact || typeof artifact !== "object") return { ok: false, error: "the artifact is not an object" }
  if (artifact.version !== MERGE_ARTIFACT_VERSION) {
    return { ok: false, error: `artifact version ${String(artifact.version)} is not ${MERGE_ARTIFACT_VERSION}` }
  }
  if (!nonEmpty(artifact.feature)) return { ok: false, error: "the artifact names no feature" }
  const review = validateReviewForApproval(artifact.review)
  if (!review.ok) return { ok: false, error: `review section: ${review.error}` }
  const verify = validateVerifyForMerge(artifact.verify)
  if (!verify.ok) return { ok: false, error: `verify section: ${verify.error}` }
  if (!isMergeShape(artifact.merge)) return { ok: false, error: "the merge section is malformed or has a failed check" }
  if (artifact.sandbox !== undefined && !isSandboxShape(artifact.sandbox)) {
    return { ok: false, error: "the sandbox section is malformed" }
  }
  const reviewed = artifact.review.reviewed_tree
  if (artifact.verify.tree !== reviewed) {
    return {
      ok: false,
      error: `stale proof: the review covered tree ${reviewed.slice(0, 12)}, but verify ran on ${artifact.verify.tree.slice(0, 12)}`,
    }
  }
  if (artifact.merge.tree !== reviewed) {
    return {
      ok: false,
      error: `stale proof: the review covered tree ${reviewed.slice(0, 12)}, but the merge produced ${artifact.merge.tree.slice(0, 12)}`,
    }
  }
  return { ok: true }
}

/** The version-1 shape: identity fields + passing merge checks, no review/verify. */
function isLegacyArtifact(value: unknown): value is LegacyMergeArtifactV1 {
  if (!value || typeof value !== "object") return false
  const artifact = value as LegacyMergeArtifactV1
  if (artifact.version !== 1) return false
  const identity = [artifact.feature, artifact.merged_sha, artifact.head, artifact.tree, artifact.at]
  if (identity.some((field) => !nonEmpty(field))) return false
  if (typeof artifact.branch !== "string") return false
  if (artifact.source !== "finish" && artifact.source !== "reconcile") return false
  if (!Array.isArray(artifact.checks) || artifact.checks.length === 0) return false
  return artifact.checks.every(isCheckValue) && artifact.checks.every((check) => check.ok)
}

/** Record the complete proof; a failing check list or a stale chain is refused. */
export function writeMergeArtifact(root: string, artifact: MergeArtifact): WriteResult {
  if (!safeFeatureID(artifact.feature)) {
    return { ok: false, error: `invalid feature id for a merge-audit artifact: ${JSON.stringify(artifact.feature)}` }
  }
  const proof = validateArtifactProof(artifact)
  if (!proof.ok) return { ok: false, error: `refusing to record an incomplete merge proof: ${proof.error}` }
  const file = mergeArtifactPath(root, artifact.feature)
  const write = writeAtomic(file, artifact)
  return write.ok ? { ok: true, path: file } : { ok: false, error: write.error }
}

function writeAtomic(file: string, data: unknown): { ok: true } | { ok: false; error: string } {
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf-8")
    renameSync(tmp, file)
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, error: `could not write ${path.basename(file)}: ${message}` }
  }
}

function readStaging(root: string, id: string): ProofStaging | undefined {
  if (!safeFeatureID(id)) return undefined
  const file = proofStagingPath(root, id)
  if (!existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(file, "utf-8")) as ProofStaging
    if (!parsed || parsed.version !== PROOF_STAGING_VERSION) return undefined
    if (parsed.feature !== id) return undefined
    return parsed
  } catch {
    return undefined
  }
}

function writeStaging(root: string, id: string, staging: ProofStaging): { ok: true } | { ok: false; error: string } {
  return writeAtomic(proofStagingPath(root, id), staging)
}

/**
 * Record the reviewer's verdict. Only the `reviewer` agent may write it, and the
 * reviewer model must differ from the author's: the structural cross-model rule
 * is part of the proof, not a convention.
 */
export function writeReviewSection(root: string, id: string, review: ReviewSection): WriteResult {
  if (!safeFeatureID(id)) return { ok: false, error: `invalid feature id: ${JSON.stringify(id)}` }
  if (!isReviewShape(review)) return { ok: false, error: "refusing to record a malformed review section" }
  if (review.reviewer.agent !== "reviewer") {
    return {
      ok: false,
      error: `only the reviewer agent may write the review section; got "${review.reviewer.agent}"`,
    }
  }
  if (review.reviewer.model === review.author.model) {
    return {
      ok: false,
      error: `self-review refused: reviewer and author both run on "${review.reviewer.model}"`,
    }
  }
  const existing = readStaging(root, id)
  // A new verdict for a different tree invalidates any verify result: it was
  // produced for content the reviewer no longer approved.
  const keepVerify = existing?.verify && existing.review?.reviewed_tree === review.reviewed_tree ? existing.verify : undefined
  const written = writeStaging(root, id, {
    version: PROOF_STAGING_VERSION,
    feature: id,
    review,
    ...(keepVerify ? { verify: keepVerify } : {}),
  })
  return written.ok ? { ok: true, path: proofStagingPath(root, id) } : written
}

/** Read the reviewer's staged verdict, refusing a malformed or missing one. */
export function readReviewSection(root: string, id: string): SectionResult<ReviewSection> {
  const staging = readStaging(root, id)
  if (!staging?.review) {
    return {
      ok: false,
      error: `no review verdict recorded for "${id}"; the reviewer must call review_verdict before approval`,
    }
  }
  if (!isReviewShape(staging.review)) return { ok: false, error: `the staged review for "${id}" is malformed` }
  return { ok: true, section: staging.review }
}

/**
 * Record the verify result. Only `finish` calls this, after the rebase, and only
 * for the tree the review approved.
 */
export function writeVerifySection(root: string, id: string, verify: VerifySection): WriteResult {
  if (!safeFeatureID(id)) return { ok: false, error: `invalid feature id: ${JSON.stringify(id)}` }
  if (!isVerifyShape(verify)) return { ok: false, error: "refusing to record an empty or malformed verify section" }
  const staging = readStaging(root, id)
  if (!staging?.review) {
    return { ok: false, error: `cannot record verify for "${id}": no review section exists` }
  }
  if (staging.review.reviewed_tree !== verify.tree) {
    return {
      ok: false,
      error: `cannot record verify for "${id}": the review covered tree ${staging.review.reviewed_tree.slice(0, 12)}, verify ran on ${verify.tree.slice(0, 12)}`,
    }
  }
  const written = writeStaging(root, id, { ...staging, verify })
  return written.ok ? { ok: true, path: proofStagingPath(root, id) } : written
}

/**
 * Re-anchor an already-APPROVED verdict to the tree a CLEAN rebase produced.
 *
 * Used only by the merge queue: stacking branch B onto branch A changes the
 * worktree tree (A's files are now present) without changing B's own patch —
 * git preserves it when the rebase is clean, and a conflict aborts the stack
 * before this runs. The verdict, the AC and the checks are untouched; only the
 * tree the proof describes moves to the tree that will merge. The single-item
 * `finish` path never calls this: there, a different tree is a stale review.
 */
export function reanchorReview(root: string, id: string, tree: string): WriteResult {
  if (!safeFeatureID(id)) return { ok: false, error: `invalid feature id: ${JSON.stringify(id)}` }
  if (!nonEmpty(tree)) return { ok: false, error: "cannot re-anchor a review to an empty tree" }
  const staging = readStaging(root, id)
  if (!staging?.review) {
    return { ok: false, error: `no review verdict recorded for "${id}"; the reviewer must call review_verdict before the queue merges it` }
  }
  const approval = validateReviewForApproval(staging.review)
  if (!approval.ok) return { ok: false, error: approval.error }
  const review: ReviewSection = { ...staging.review, reviewed_tree: tree }
  const keepVerify = staging.verify?.tree === tree ? staging.verify : undefined
  const written = writeStaging(root, id, {
    version: PROOF_STAGING_VERSION,
    feature: id,
    review,
    ...(keepVerify ? { verify: keepVerify } : {}),
  })
  return written.ok ? { ok: true, path: proofStagingPath(root, id) } : written
}

/** Read a staged verify result, when one exists for the given tree. */
export function readVerifySection(root: string, id: string): SectionResult<VerifySection> {
  const staging = readStaging(root, id)
  if (!staging?.verify) return { ok: false, error: `no verify result recorded for "${id}"` }
  if (!isVerifyShape(staging.verify)) return { ok: false, error: `the staged verify for "${id}" is malformed` }
  return { ok: true, section: staging.verify }
}

/** Drop all staged proof for an item (after the artifact is written or on abort). */
export function clearProofStaging(root: string, id: string): void {
  try {
    rmSync(proofStagingPath(root, id), { force: true })
  } catch {
    // Best-effort: a leftover staging file cannot authorize anything on its own.
  }
}

/** Compose the final artifact from the staged review/verify and the merge audit. */
export function composeArtifact(input: {
  feature: string
  review: ReviewSection
  verify: VerifySection
  merge: MergeSection
  sandbox?: SandboxSection
}): MergeArtifact {
  return {
    version: MERGE_ARTIFACT_VERSION,
    feature: input.feature,
    review: input.review,
    verify: input.verify,
    merge: input.merge,
    ...(input.sandbox ? { sandbox: input.sandbox } : {}),
  }
}

/**
 * Read the proof file, without judging whether it still matches the trunk.
 *
 * Both versions parse here: the caller's MODE decides whether a v1 artifact is
 * acceptable (history) or must be refused (transition).
 */
export function readMergeArtifact(root: string, id: string): ReadResult {
  if (!safeFeatureID(id)) return { ok: false, error: `invalid feature id: ${JSON.stringify(id)}` }
  const file = mergeArtifactPath(root, id)
  if (!existsSync(file)) {
    return {
      ok: false,
      error: `no merge proof at ${MERGE_ARTIFACT_DIR}/${id}.json; run worktree finish so the review, verify and merge are audited and recorded`,
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, "utf-8"))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, error: `${MERGE_ARTIFACT_DIR}/${id}.json is not valid JSON: ${message}` }
  }
  const version = (parsed as { version?: unknown })?.version
  if (version === 1) {
    if (!isLegacyArtifact(parsed)) {
      return { ok: false, error: `${MERGE_ARTIFACT_DIR}/${id}.json is a malformed version-1 artifact` }
    }
    if (parsed.feature !== id) {
      return { ok: false, error: `${MERGE_ARTIFACT_DIR}/${id}.json proves ${JSON.stringify(parsed.feature)}, not ${JSON.stringify(id)}` }
    }
    return { ok: true, artifact: parsed }
  }
  if (version !== MERGE_ARTIFACT_VERSION) {
    return { ok: false, error: `${MERGE_ARTIFACT_DIR}/${id}.json has unknown artifact version ${String(version)}` }
  }
  const proof = validateArtifactProof(parsed as MergeArtifact)
  if (!proof.ok) {
    return {
      ok: false,
      error: `${MERGE_ARTIFACT_DIR}/${id}.json is not a complete merge proof: ${proof.error}`,
    }
  }
  const artifact = parsed as MergeArtifact
  if (artifact.feature !== id) {
    return { ok: false, error: `${MERGE_ARTIFACT_DIR}/${id}.json proves ${JSON.stringify(artifact.feature)}, not ${JSON.stringify(id)}` }
  }
  return { ok: true, artifact }
}

function gitOutput(root: string, args: string[]): string | undefined {
  try {
    const result = Bun.spawnSync(["git", ...args], { killSignal: "SIGKILL", timeout: 60_000, cwd: root, stdout: "pipe", stderr: "pipe" })
    return result.exitCode === 0 ? new TextDecoder().decode(result.stdout).trim() : undefined
  } catch {
    return undefined
  }
}

function gitOk(root: string, args: string[]): boolean {
  try {
    return Bun.spawnSync(["git", ...args], { killSignal: "SIGKILL", timeout: 60_000, cwd: root, stdout: "ignore", stderr: "ignore" }).exitCode === 0
  } catch {
    return false
  }
}

/**
 * The tree the worktree's CONTENT would produce on commit — including
 * uncommitted and untracked files — without touching the real index or working
 * tree. This is the tree the reviewer actually sees, so it is also the tree the
 * reviewer records and the merge must land.
 */
export function worktreeTree(directory: string): { ok: true; tree: string } | { ok: false; error: string } {
  const indexFile = path.join(os.tmpdir(), `nocowboy-proof-index-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  const env = { ...process.env, GIT_INDEX_FILE: indexFile }
  const run = (args: string[]) => {
    try {
      const result = Bun.spawnSync(["git", ...args], { killSignal: "SIGKILL", timeout: 60_000, cwd: directory, env, stdout: "pipe", stderr: "pipe" })
      return {
        ok: result.exitCode === 0,
        out: new TextDecoder().decode(result.exitCode === 0 ? result.stdout : result.stderr).trim(),
      }
    } catch (error) {
      return { ok: false, out: error instanceof Error ? error.message : String(error) }
    }
  }
  try {
    const head = run(["rev-parse", "--verify", "--quiet", "HEAD"])
    if (!head.ok) return { ok: false, error: `the worktree has no HEAD commit: ${head.out}` }
    const read = run(["read-tree", "HEAD"])
    if (!read.ok) return { ok: false, error: `could not seed the temporary index: ${read.out}` }
    const added = run(["add", "-A"])
    if (!added.ok) return { ok: false, error: `could not stage the worktree content: ${added.out}` }
    const tree = run(["write-tree"])
    if (!tree.ok || !tree.out) return { ok: false, error: `could not write the worktree tree: ${tree.out}` }
    return { ok: true, tree: tree.out }
  } finally {
    try {
      rmSync(indexFile, { force: true })
    } catch {
      // A leftover temp index is harmless; the next run uses a new name.
    }
  }
}

/**
 * The worktree's changed paths against the trunk: tracked changes since the
 * merge base plus untracked files. This is the input the domain checklist is
 * derived from, so the reviewer tool and the merge gate see the same list.
 */
export function changedPathsSince(
  directory: string,
  trunkRoot: string,
): { ok: true; paths: string[] } | { ok: false; error: string } {
  const head = gitOutput(trunkRoot, ["rev-parse", "HEAD"])
  if (!head) return { ok: false, error: "could not resolve the trunk HEAD for the changed paths" }
  const mergeBase = gitOutput(directory, ["merge-base", "HEAD", head])
  if (!mergeBase) return { ok: false, error: "could not find the merge base with the trunk for the changed paths" }
  const tracked = gitOutput(directory, ["diff", "--name-only", "--diff-filter=ACMRT", mergeBase])
  if (tracked === undefined) return { ok: false, error: "could not compute the tracked changed paths" }
  const untracked = gitOutput(directory, ["ls-files", "--others", "--exclude-standard"])
  if (untracked === undefined) return { ok: false, error: "could not list untracked files" }
  const paths = Array.from(
    new Set(
      `${tracked}\n${untracked}`
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  )
  return { ok: true, paths }
}

/**
 * `transition`: the artifact must describe the CURRENT HEAD and tree (the
 * writer). `history`: the merged commit and audited head must be ancestors of
 * HEAD (completion-audit and reconcile, where later commits are expected). Both modes
 * require the complete three-section proof.
 */
export function verifyMergeArtifact(
  root: string,
  id: string,
  options: { mode?: "transition" | "history"; mergedSha?: string } = {},
): { ok: true; artifact: AnyMergeArtifact; legacy?: true } | { ok: false; error: string } {
  const read = readMergeArtifact(root, id)
  if (!read.ok) return read
  const artifact = read.artifact
  const merge = artifact.version === 1 ? artifact : artifact.merge

  if (options.mergedSha && merge.merged_sha !== options.mergedSha) {
    return { ok: false, error: `the artifact certifies ${merge.merged_sha.slice(0, 12)}, not ${options.mergedSha.slice(0, 12)}` }
  }
  if (!gitOk(root, ["merge-base", "--is-ancestor", merge.merged_sha, "HEAD"])) {
    return { ok: false, error: `the audited merge commit ${merge.merged_sha.slice(0, 12)} is not in HEAD` }
  }
  if (options.mode === "history") {
    if (!gitOk(root, ["merge-base", "--is-ancestor", merge.head, "HEAD"])) {
      return { ok: false, error: `the audited HEAD ${merge.head.slice(0, 12)} is not in this trunk` }
    }
    // A v1 artifact is accepted as history and ONLY as history: migration rule
    // for merges recorded before the review/verify chain existed.
    return artifact.version === 1 ? { ok: true, artifact, legacy: true } : { ok: true, artifact }
  }
  if (artifact.version === 1) {
    return {
      ok: false,
      error:
        "the artifact is version 1 (merge-only). It cannot authorize a new transition; finish must write the version-2 review+verify+merge proof.",
    }
  }
  const head = gitOutput(root, ["rev-parse", "HEAD"])
  const tree = gitOutput(root, ["rev-parse", "HEAD^{tree}"])
  if (!head || !tree) return { ok: false, error: "could not resolve the trunk HEAD and tree" }
  if (merge.head !== head) {
    return { ok: false, error: `the artifact audited HEAD ${merge.head.slice(0, 12)}, but the trunk is at ${head.slice(0, 12)}` }
  }
  if (merge.tree !== tree) {
    return { ok: false, error: `the artifact audited tree ${merge.tree.slice(0, 12)}, but the trunk tree is ${tree.slice(0, 12)}` }
  }
  return { ok: true, artifact }
}

// ── Domain checklist ──────────────────────────────────────────────────────
//
// The review must carry a minimal domain checklist derived from the changed
// paths, not a fixed questionnaire. Adding a dependency, a schema or a public
// API is the one class of change that also needs an explicit architect decision.

const DEPENDENCY_PATHS =
  /(^|\/)(package\.json|package-lock\.json|bun\.lockb?|pnpm-lock\.yaml|yarn\.lock|Cargo\.(toml|lock)|go\.(mod|sum)|requirements[^/]*\.txt|pyproject\.toml|poetry\.lock|Gemfile)$/i
const DATA_PATHS = /(^|\/)(migrations?|prisma|schema|schemas|db|database)(\/|\.)/i
const SQL_PATHS = /\.sql$/i
const UI_PATHS = /\.(svelte|tsx|jsx|vue|css|scss|sass|less|html)$/i
const UI_DIRS = /(^|\/)(components?|pages?|screens?|styles?)\//i
const INFRA_PATHS =
  /(^|\/)(Dockerfile|docker-compose[^/]*|\.github\/workflows|terraform|helm|k8s|kubernetes|infra|ops)(\/|\.|$)/i
const SECURITY_PATHS = /(^|\/)(auth|permission|permissions|secret|secrets|crypto|security|oauth|session)(\/|\.|-)/i
const ENV_PATHS = /(^|\/)\.env(\.|$)/i
const PUBLIC_API_PATHS = /(^|\/)(index\.ts|index\.js|openapi[^/]*|public-api[^/]*)(\/|\.|$)/i
const DECLARATION_PATHS = /\.d\.ts$/i
const SDK_PATHS = /(^|\/)sdk\//i

interface DomainCheckRequirement {
  id: "security" | "data" | "ui" | "infra" | "deps" | "architect_signoff"
  reason: string
}

function anyMatch(paths: string[], pattern: RegExp): boolean {
  return paths.some((file) => pattern.test(file))
}

function normalizePaths(paths: string[]): string[] {
  return paths.map((file) => file.replace(/\\/g, "/").replace(/^\.\//, "")).filter(Boolean)
}

/**
 * The domains a review of these paths must explicitly cover. Pure and stable:
 * the reviewer tool and its tests agree on what is required.
 */
export function requiredDomainChecks(changedPaths: string[]): DomainCheckRequirement[] {
  const paths = normalizePaths(changedPaths)
  const required: DomainCheckRequirement[] = []
  if (anyMatch(paths, SECURITY_PATHS) || anyMatch(paths, ENV_PATHS)) {
    required.push({ id: "security", reason: "the change touches auth, secrets or a trust boundary" })
  }
  const schema = anyMatch(paths, DATA_PATHS) || anyMatch(paths, SQL_PATHS)
  if (schema) required.push({ id: "data", reason: "the change touches a schema or migration" })
  if (anyMatch(paths, UI_PATHS) || anyMatch(paths, UI_DIRS)) {
    required.push({ id: "ui", reason: "the change touches user-visible UI" })
  }
  if (anyMatch(paths, INFRA_PATHS)) required.push({ id: "infra", reason: "the change touches build, CI or deployment" })
  const dependency = anyMatch(paths, DEPENDENCY_PATHS)
  if (dependency) required.push({ id: "deps", reason: "the change touches dependency manifests or lockfiles" })
  const publicApi = anyMatch(paths, PUBLIC_API_PATHS) || anyMatch(paths, DECLARATION_PATHS) || anyMatch(paths, SDK_PATHS)
  if (dependency || schema || publicApi) {
    required.push({
      id: "architect_signoff",
      reason: dependency
        ? "a dependency change needs an architect decision with alternatives and a rollback"
        : schema
          ? "a schema change needs an architect decision with alternatives and a rollback"
          : "a public API change needs an architect decision with alternatives and a rollback",
    })
  }
  return required
}

/**
 * Enforce the checklist: every required domain is named in the review, with a
 * status and a reason. `architect_signoff` must state the alternatives and the
 * rollback path — an empty acknowledgement is not a decision.
 */
export function validateDomainChecks(
  checks: DomainCheck[],
  required: DomainCheckRequirement[],
): { ok: true } | { ok: false; error: string } {
  const byId = new Map(checks.map((check) => [check.id, check]))
  for (const requirement of required) {
    const check = byId.get(requirement.id)
    if (!check) return { ok: false, error: `the review is missing the "${requirement.id}" check: ${requirement.reason}` }
    if (check.status === "fail") return { ok: false, error: `the "${requirement.id}" check failed: ${check.evidence}` }
    if (!check.evidence.trim()) return { ok: false, error: `the "${requirement.id}" check has no evidence` }
    if (requirement.id === "architect_signoff") {
      const evidence = check.evidence.toLowerCase()
      if (!evidence.includes("alternative") || !evidence.includes("rollback")) {
        return {
          ok: false,
          error: 'the "architect_signoff" check must name the alternatives and the rollback path',
        }
      }
    }
  }
  return { ok: true }
}
