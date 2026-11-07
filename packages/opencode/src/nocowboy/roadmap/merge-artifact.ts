// The merge-audit artifact — the only proof that lets an item become `merged`.
//
// `evaluateMergeAudit` proves a fast-forward merge landed the branch, but a
// status write can still claim `merged` without running it. Twice in 1.24.0 the
// roadmap said merged while the trunk had no files: the plan and the git state
// diverged and only a later reconcile caught it.
//
// The artifact closes that hole. `worktree finish` (or crash-recovery
// `reconcile`) writes it AFTER the merge audit passed, and it names the trunk
// HEAD and tree the audit actually saw. The roadmap status writer refuses to
// flip an item to `merged` unless that file exists and still matches the trunk,
// so a metadata-only write is impossible — no artifact, no transition.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"

/** Directory, relative to the repository root, where proofs are recorded. */
export const MERGE_ARTIFACT_DIR = "docs/attestations/merge-audits"

/** Bump when the artifact shape changes in an incompatible way. */
export const MERGE_ARTIFACT_VERSION = 1

export interface MergeArtifactCheck {
  name: string
  ok: boolean
  detail?: string
}

/**
 * The durable record of one passing merge audit.
 *
 * `head` and `tree` are the trunk state immediately after the merge. The
 * transition check compares them with the live trunk: an artifact from a
 * different commit cannot authorize this status write. `merged_sha` is the
 * commit that carried the branch content into the trunk and stays verifiable
 * by history after later commits move HEAD.
 */
export interface MergeArtifact {
  version: number
  /** Roadmap feature id this proof belongs to. */
  feature: string
  /** Task branch whose content landed. */
  branch: string
  /** Commit that carried the branch content into the trunk. */
  merged_sha: string
  /** Trunk HEAD the audit saw right after the merge. */
  head: string
  /** `git rev-parse HEAD^{tree}` at the same moment. */
  tree: string
  /** ISO timestamp of the recorded audit. */
  at: string
  /** Which path produced the proof. */
  source: "finish" | "reconcile"
  /** `evaluateMergeAudit` checks, all of which must have passed. */
  checks: MergeArtifactCheck[]
}

export type WriteMergeArtifactResult =
  | { ok: true; path: string }
  | { ok: false; error: string }

export type ReadMergeArtifactResult =
  | { ok: true; artifact: MergeArtifact }
  | { ok: false; error: string }

/** Feature ids become a file name; refuse anything that could escape the dir. */
function safeFeatureID(id: string): boolean {
  if (!id || id !== id.trim()) return false
  if (id === "." || id === ".." || id.includes("..")) return false
  return !id.includes("/") && !id.includes("\\")
}

/** Absolute path of the proof file for one feature. */
export function mergeArtifactPath(root: string, id: string): string {
  return path.join(root, MERGE_ARTIFACT_DIR, `${id}.json`)
}

/** Repo-relative path, for the metadata commit's `git add`. */
export function mergeArtifactRelativePath(id: string): string {
  return `${MERGE_ARTIFACT_DIR}/${id}.json`
}

function isCheck(value: unknown): value is MergeArtifactCheck {
  if (!value || typeof value !== "object") return false
  const check = value as MergeArtifactCheck
  return typeof check.name === "string" && check.name.length > 0 && typeof check.ok === "boolean"
}

function isValidArtifact(value: unknown): value is MergeArtifact {
  if (!value || typeof value !== "object") return false
  const artifact = value as MergeArtifact
  if (artifact.version !== MERGE_ARTIFACT_VERSION) return false
  if (typeof artifact.feature !== "string" || artifact.feature.length === 0) return false
  if (typeof artifact.branch !== "string") return false
  if (typeof artifact.merged_sha !== "string" || artifact.merged_sha.length === 0) return false
  if (typeof artifact.head !== "string" || artifact.head.length === 0) return false
  if (typeof artifact.tree !== "string" || artifact.tree.length === 0) return false
  if (typeof artifact.at !== "string") return false
  if (artifact.source !== "finish" && artifact.source !== "reconcile") return false
  if (!Array.isArray(artifact.checks) || artifact.checks.length === 0) return false
  return artifact.checks.every(isCheck)
}

/**
 * Record a passing merge audit. A failing check list is refused: the artifact
 * exists to certify a merge, not to document one that did not land.
 */
export function writeMergeArtifact(root: string, artifact: MergeArtifact): WriteMergeArtifactResult {
  if (!safeFeatureID(artifact.feature)) {
    return { ok: false, error: `invalid feature id for a merge-audit artifact: ${JSON.stringify(artifact.feature)}` }
  }
  if (!isValidArtifact(artifact)) {
    return { ok: false, error: "refusing to record a malformed merge-audit artifact" }
  }
  if (!artifact.checks.every((check) => check.ok)) {
    return { ok: false, error: "refusing to record a merge-audit artifact whose checks did not pass" }
  }
  const file = mergeArtifactPath(root, artifact.feature)
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(artifact, null, 2) + "\n", "utf-8")
    renameSync(tmp, file)
  } catch (error: any) {
    return { ok: false, error: `could not write ${MERGE_ARTIFACT_DIR}/${artifact.feature}.json: ${error?.message ?? error}` }
  }
  return { ok: true, path: file }
}

/** Read the proof file, without judging whether it still matches the trunk. */
export function readMergeArtifact(root: string, id: string): ReadMergeArtifactResult {
  if (!safeFeatureID(id)) return { ok: false, error: `invalid feature id: ${JSON.stringify(id)}` }
  const file = mergeArtifactPath(root, id)
  if (!existsSync(file)) {
    return {
      ok: false,
      error: `no merge-audit artifact at ${MERGE_ARTIFACT_DIR}/${id}.json; run worktree finish (or reconcile) so the merge is audited and recorded`,
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, "utf-8"))
  } catch (error: any) {
    return { ok: false, error: `${MERGE_ARTIFACT_DIR}/${id}.json is not valid JSON: ${error?.message ?? error}` }
  }
  if (!isValidArtifact(parsed)) {
    return { ok: false, error: `${MERGE_ARTIFACT_DIR}/${id}.json is not a valid merge-audit artifact` }
  }
  if (parsed.feature !== id) {
    return { ok: false, error: `${MERGE_ARTIFACT_DIR}/${id}.json proves ${JSON.stringify(parsed.feature)}, not ${JSON.stringify(id)}` }
  }
  if (!parsed.checks.every((check) => check.ok)) {
    return { ok: false, error: `${MERGE_ARTIFACT_DIR}/${id}.json records a failed merge audit` }
  }
  return { ok: true, artifact: parsed }
}

function gitOutput(root: string, args: string[]): string | undefined {
  try {
    const result = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" })
    if (result.exitCode !== 0) return undefined
    return new TextDecoder().decode(result.stdout).trim()
  } catch {
    return undefined
  }
}

function gitOk(root: string, args: string[]): boolean {
  try {
    const result = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "ignore", stderr: "ignore" })
    return result.exitCode === 0
  } catch {
    return false
  }
}

export interface VerifyMergeArtifactOptions {
  /**
   * `transition` (default) requires the artifact to describe the CURRENT HEAD
   * and tree — the write is happening at the merge commit. `history` only
   * requires the recorded merge commit (and the audited head) to be ancestors
   * of HEAD, which is how audit #2 re-checks a merge after later commits.
   */
  mode?: "transition" | "history"
  /** When given, the artifact must certify exactly this merged commit. */
  mergedSha?: string
}

export type VerifyMergeArtifactResult =
  | { ok: true; artifact: MergeArtifact }
  | { ok: false; error: string }

/**
 * Prove that a recorded merge audit authorizes the merge state the writer is
 * about to claim. Never throws; every failure is an actionable error string.
 */
export function verifyMergeArtifact(
  root: string,
  id: string,
  options: VerifyMergeArtifactOptions = {},
): VerifyMergeArtifactResult {
  const read = readMergeArtifact(root, id)
  if (!read.ok) return read
  const artifact = read.artifact

  if (options.mergedSha && artifact.merged_sha !== options.mergedSha) {
    return { ok: false, error: `the merge-audit artifact certifies ${artifact.merged_sha.slice(0, 12)}, not ${options.mergedSha.slice(0, 12)}` }
  }
  if (!gitOk(root, ["merge-base", "--is-ancestor", artifact.merged_sha, "HEAD"])) {
    return { ok: false, error: `the audited merge commit ${artifact.merged_sha.slice(0, 12)} is not in HEAD` }
  }

  const mode = options.mode ?? "transition"
  if (mode === "transition") {
    const head = gitOutput(root, ["rev-parse", "HEAD"])
    const tree = gitOutput(root, ["rev-parse", "HEAD^{tree}"])
    if (!head || !tree) return { ok: false, error: "could not resolve the trunk HEAD and tree" }
    if (artifact.head !== head) {
      return { ok: false, error: `the artifact audited HEAD ${artifact.head.slice(0, 12)}, but the trunk is at ${head.slice(0, 12)}` }
    }
    if (artifact.tree !== tree) {
      return { ok: false, error: `the artifact audited tree ${artifact.tree.slice(0, 12)}, but the trunk tree is ${tree.slice(0, 12)}` }
    }
    return { ok: true, artifact }
  }

  // History mode: the proof must still describe work that is in this trunk.
  if (!gitOk(root, ["merge-base", "--is-ancestor", artifact.head, "HEAD"])) {
    return { ok: false, error: `the audited HEAD ${artifact.head.slice(0, 12)} is not in this trunk` }
  }
  return { ok: true, artifact }
}
