// The merge-audit artifact — the only proof that lets an item become `merged`.
//
// `evaluateMergeAudit` proves a fast-forward merge landed the branch, but a
// status write can still claim `merged` without running it (twice in 1.24.0).
// `finish` records this artifact after the audit passes; the roadmap writer
// refuses the transition unless the artifact still matches the trunk. No
// artifact, no transition — a metadata-only write is impossible.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"

/** Directory, relative to the repository root, where proofs are recorded. */
const MERGE_ARTIFACT_DIR = "docs/attestations/merge-audits"
/** Bump when the artifact shape changes in an incompatible way. */
export const MERGE_ARTIFACT_VERSION = 1

interface MergeArtifactCheck {
  name: string
  ok: boolean
  detail?: string
}

/**
 * One passing merge audit. `head`/`tree` are the trunk state immediately after
 * the merge; `merged_sha` stays verifiable by history after later commits.
 */
interface MergeArtifact {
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

type WriteResult = { ok: true; path: string } | { ok: false; error: string }
type ReadResult = { ok: true; artifact: MergeArtifact } | { ok: false; error: string }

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

/** Record a passing merge audit; a failing check list is refused. */
export function writeMergeArtifact(root: string, artifact: MergeArtifact): WriteResult {
  if (!safeFeatureID(artifact.feature)) {
    return { ok: false, error: `invalid feature id for a merge-audit artifact: ${JSON.stringify(artifact.feature)}` }
  }
  if (!isValidArtifact(artifact)) return { ok: false, error: "refusing to record a malformed merge-audit artifact" }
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
function readMergeArtifact(root: string, id: string): ReadResult {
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
  if (!isValidArtifact(parsed)) return { ok: false, error: `${MERGE_ARTIFACT_DIR}/${id}.json is not a valid merge-audit artifact` }
  if (parsed.feature !== id) {
    return { ok: false, error: `${MERGE_ARTIFACT_DIR}/${id}.json proves ${JSON.stringify(parsed.feature)}, not ${JSON.stringify(id)}` }
  }
  if (!parsed.checks.every((check) => check.ok)) return { ok: false, error: `${MERGE_ARTIFACT_DIR}/${id}.json records a failed merge audit` }
  return { ok: true, artifact: parsed }
}

function gitOutput(root: string, args: string[]): string | undefined {
  try {
    const result = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" })
    return result.exitCode === 0 ? new TextDecoder().decode(result.stdout).trim() : undefined
  } catch {
    return undefined
  }
}

function gitOk(root: string, args: string[]): boolean {
  try {
    return Bun.spawnSync(["git", ...args], { cwd: root, stdout: "ignore", stderr: "ignore" }).exitCode === 0
  } catch {
    return false
  }
}

/**
 * `transition`: the artifact must describe the CURRENT HEAD and tree (the
 * writer). `history`: the merged commit and audited head must be ancestors of
 * HEAD (audit #2 and reconcile, where later commits are expected).
 */
export function verifyMergeArtifact(
  root: string,
  id: string,
  options: { mode?: "transition" | "history"; mergedSha?: string } = {},
): { ok: true; artifact: MergeArtifact } | { ok: false; error: string } {
  const read = readMergeArtifact(root, id)
  if (!read.ok) return read
  const artifact = read.artifact

  if (options.mergedSha && artifact.merged_sha !== options.mergedSha) {
    return { ok: false, error: `the artifact certifies ${artifact.merged_sha.slice(0, 12)}, not ${options.mergedSha.slice(0, 12)}` }
  }
  if (!gitOk(root, ["merge-base", "--is-ancestor", artifact.merged_sha, "HEAD"])) {
    return { ok: false, error: `the audited merge commit ${artifact.merged_sha.slice(0, 12)} is not in HEAD` }
  }
  if (options.mode === "history") {
    if (!gitOk(root, ["merge-base", "--is-ancestor", artifact.head, "HEAD"])) {
      return { ok: false, error: `the audited HEAD ${artifact.head.slice(0, 12)} is not in this trunk` }
    }
    return { ok: true, artifact }
  }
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
