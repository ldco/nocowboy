// Active vs finished roadmap.
//
// `docs/roadmap.json` is the plan the conductor works on. Once a feature is
// terminal (`done` or `abandoned`), keeping it in the active file makes the file
// grow without bound and every reader pay for history it never acts on. Terminal
// features move to `docs/roadmap-finished.json`; the active file keeps only
// what is still actionable. Verification is scoped too: ordinary audits check
// the active plan, so the finished archive is not re-tested on every commit
// (`--all` is the explicit full check).
//
// History is not lost: every reader (verify, docs generation, progress) merges
// both files, so a done feature is still verified and still appears in
// CHANGELOG.md. Archiving is a storage split, not a deletion.
//
// A finished feature may point at the backlog file it came from (`source`). When
// it is archived, that file moves from `docs/backlog/working/` to
// `docs/backlog/finished/` — the last step of the backlog lifecycle.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { MERGED_STATUS, REVIEW_STATUS, TERMINAL_STATUSES, normalizeStatus } from "./status"
import { withTrunkLockSync } from "./trunk-lock"
import { LockTimeout } from "@/nocowboy/workspace/file-lock"
import { verifyMergeArtifact } from "./merge-artifact"
import { clearRemediation, clearRemediationAttempts, escalatedAtOf, escalationPendingOf, markEscalated, markEscalationPending, remediationAttempts, remediationExhausted, remediationOf, remediationRecord, setRemediation, setRemediationAttempts, type RemediationPlan } from "./remediation"

export const ACTIVE_ROADMAP_PATH = "docs/roadmap.json"
export const FINISHED_ROADMAP_PATH = "docs/roadmap-finished.json"

/** Statuses that never need to stay in the active roadmap. */
export { TERMINAL_STATUSES } from "./status"

export interface RoadmapVersion {
  tag: string
  description?: string
  date?: string
  [key: string]: unknown
}

/**
 * The durable audit trail of one review cycle. `merged` is a real state, not
 * a cosmetic badge: the item is verified by completion-audit in this state and only a
 * passing audit may flip it to `done`.
 */
export interface ReviewAudit {
  ok: boolean
  /** ISO timestamp of the audit run. */
  at: string
  /** Trunk HEAD the audit verified, when the runner could resolve it. */
  head?: string
  /** Verifier command that produced this result. */
  command?: string
  /** Tail of the verifier output when it failed. */
  error?: string
  /**
   * Which audit produced the verdict. Absent on legacy rows means `full`.
   * A `scoped` verdict is an early boundary signal: it is durable evidence
   * that the feature's own proof passed, but it never promotes anything.
   * A `completion` verdict verified the merged work in flight (merged rows plus
   * one-hop dependents) and promoted the passing ones without sweeping the
   * finished archive.
   */
  mode?: "full" | "scoped" | "completion"
  /** The deterministic scope this verdict covered (see `computeAuditScope`). */
  scope?: { features: string[]; mergedSinceLast: string[]; dependents: string[]; reason: string }
}

export interface FeatureReview {
  /** ISO timestamp of the move into `in_review` (reviewer stage). */
  started_at: string
  /** ISO timestamp of the fast-forward merge that produced `merged`. */
  merged_at?: string
  /**
   * Commit that landed in the trunk for this item. It is the durable proof of
   * the merge: the task branch is deleted after `finish`, so without this SHA
   * a later audit cannot tell merged work from a status written by mistake.
   */
  merged_sha?: string
  /** ISO timestamp of the passing audit that completed the item. */
  completed_at?: string
  /** ISO timestamp of the latest failing audit. */
  failed_at?: string
  /** Number of review cycles this item has been through. */
  attempts?: number
  /** The latest audit result. */
  audit?: ReviewAudit
  /** The batch-review verdict recorded at merge time (durable promotion evidence). */
  batch?: FeatureReviewBatch
}

/**
 * The batch-review verdict recorded when the item merged.
 *
 * This is the durable per-item evidence completion-audit reads. It lives on the
 * roadmap row, which is committed with the plan, instead of the gitignored
 * `.nocowboy/audit/batch-review.json` ledger that any trunk clean wipes. A
 * `waived` row is an explicit, recorded decision (the merge ran without a gate,
 * or a human waived pre-gate history after proving the merge is in the trunk) —
 * never a silent pass.
 */
export interface FeatureReviewBatch {
  status: "pass" | "skipped" | "blocked" | "unchecked" | "waived"
  reason: string
  batchId?: string
  at: string
  ruleVersion?: string
}

export interface RoadmapFeature {
  id: string
  title?: string
  status?: string
  /** Repo-relative backlog file this feature came from, when imported. */
  source?: string
  /** Review/audit trail for the in_review -> merged -> done lifecycle. */
  review?: FeatureReview
  [key: string]: unknown
}

export interface RoadmapFile {
  versions?: RoadmapVersion[]
  features?: RoadmapFeature[]
  /** 2 = two-status lifecycle: in_review (reviewer) vs merged (completion-audit). */
  status_model?: number
  [key: string]: unknown
}

function read(file: string): RoadmapFile {
  return JSON.parse(readFileSync(file, "utf-8")) as RoadmapFile
}

/**
 * A cached parse and the file identity it describes: `mtimeMs:size` from one
 * `stat`, cheap enough to take on every call.
 */
interface CachedRoadmapRead {
  stamp: string
  value: RoadmapFile
}

/**
 * Parses reused by the read-only surface, keyed by absolute path.
 *
 * The TUI re-reads the roadmap on a timer; `docs/roadmap.json` alone is
 * ~0.7 MB and a parse of it plus the archive produced ~0.8 MB of garbage per
 * tick on a file that had not changed for hours. The collector does not return
 * that arena promptly, so anonymous memory climbed to the memory watcher's kill
 * threshold and the process restarted mid-run (measured 2026-11-12, see
 * `docs/analysis/roadmap-repoll-memory-2026-11.md`).
 *
 * Only `readRoadmapPair` uses this cache, and its callers treat the result as
 * read-only. Every mutation path calls `read()` directly and therefore always
 * parses a private copy — a writer must never mutate a cached tree.
 */
const readCache = new Map<string, CachedRoadmapRead>()

/** Drop cached parses. Tests that rewrite a file with an identical stamp use it. */
export function resetRoadmapReadCache(): void {
  readCache.clear()
}

function fileStamp(file: string): string | undefined {
  try {
    const stats = statSync(file)
    return `${stats.mtimeMs}:${stats.size}`
  } catch {
    return undefined
  }
}

/**
 * Parse a roadmap file, reusing the previous parse while its identity is
 * unchanged. A file replaced between the stat and the read is not cached: the
 * entry would otherwise be stored under its predecessor's stamp and served for
 * content it does not hold.
 */
function readCached(file: string): RoadmapFile {
  const before = fileStamp(file)
  if (before !== undefined) {
    const hit = readCache.get(file)
    if (hit && hit.stamp === before) return hit.value
  }
  const value = JSON.parse(readFileSync(file, "utf-8")) as RoadmapFile
  const after = fileStamp(file)
  if (after !== undefined && after === before) readCache.set(file, { stamp: after, value })
  return value
}

/**
 * Every roadmap mutation is one read-modify-write. The lock is what keeps it a
 * single transaction across processes: two runners that both read before either
 * writes would otherwise drop one status on the floor. Reentrant, so an audit
 * or finish holding the async trunk section does not deadlock here.
 *
 * The section is synchronous, so it runs on the event loop and gives up after
 * the lock's sync timeout instead of blocking the caller. A trunk held by
 * another live process is therefore an ordinary failure of this mutation, not
 * an exception: it is reported through the same `{ok:false, error}` result the
 * other failure modes use (missing file, invalid JSON, failed write), which
 * every caller already handles. Throwing here would escape the call sites that
 * only check `result.ok` — the conductor's item pipeline among them.
 */
function locked<T extends { ok: boolean; error?: string }>(
  root: string,
  fn: () => T,
  busy: () => T,
  options: { timeoutMs?: number } = {},
): T {
  try {
    return withTrunkLockSync(root, fn, options)
  } catch (error) {
    if (!(error instanceof LockTimeout)) throw error
    const result = busy()
    result.ok = false
    result.error =
      `trunk is busy (${error.owner ? `held by pid ${error.owner.pid}` : "held by another process"}); ` +
      "retry when the active run releases it"
    return result
  }
}

/** Write via a temp file so a crash cannot leave half a roadmap behind. */
export function write(file: string, data: RoadmapFile): void {
  // Every roadmap written by this model carries the marker, so the one-time
  // legacy migration can never convert a genuine reviewer-stage in_review.
  data.status_model = 2
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf-8")
  renameSync(tmp, file)
}

function versions(...lists: Array<RoadmapVersion[] | undefined>): RoadmapVersion[] {
  const seen = new Set<string>()
  const out: RoadmapVersion[] = []
  for (const list of lists) {
    for (const version of list ?? []) {
      if (!version?.tag || seen.has(version.tag)) continue
      seen.add(version.tag)
      out.push(version)
    }
  }
  return out
}

/** Active first, then history; ids are unique across both. */
export function mergeRoadmaps(active: RoadmapFile, finished?: RoadmapFile): RoadmapFile {
  const features = [...(active.features ?? [])]
  const ids = new Set(features.map((feature) => feature.id))
  for (const feature of finished?.features ?? []) {
    if (!feature?.id || ids.has(feature.id)) continue
    ids.add(feature.id)
    features.push(feature)
  }
  return { ...active, versions: versions(active.versions, finished?.versions), features }
}

export function readRoadmapPair(root: string): { active?: RoadmapFile; finished?: RoadmapFile; error?: string } {
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { error: `${ACTIVE_ROADMAP_PATH} not found` }
  try {
    const active = readCached(activePath)
    const finishedPath = path.join(root, FINISHED_ROADMAP_PATH)
    const finished = existsSync(finishedPath) ? readCached(finishedPath) : undefined
    return { active, ...(finished ? { finished } : {}) }
  } catch (error: any) {
    return { error: error?.message ?? String(error) }
  }
}

/**
 * Identity of the roadmap pair as it is on disk right now: the active file and
 * the finished archive, each `mtimeMs:size`. A caller that builds an expensive
 * view caches it under this stamp, so an unchanged file reuses the view.
 */
export function roadmapReadStamp(root: string): string {
  const active = fileStamp(path.join(root, ACTIVE_ROADMAP_PATH)) ?? "missing"
  const finished = fileStamp(path.join(root, FINISHED_ROADMAP_PATH)) ?? "missing"
  return `active=${active};finished=${finished}`
}

/** Active + finished features and versions, for verification and changelogs. */
export function readRoadmapMerged(root: string): { data?: RoadmapFile; error?: string } {
  const pair = readRoadmapPair(root)
  if (pair.error || !pair.active) return { error: pair.error }
  return { data: mergeRoadmaps(pair.active, pair.finished) }
}

export interface ArchiveResult {
  ok: boolean
  /** Terminal features removed from the active roadmap. */
  moved: number
  /** Backlog files moved from `working/` to `finished/`. */
  backlogFilesMoved: number
  warnings: string[]
  error?: string
}

function uniqueTarget(dir: string, name: string): string {
  const ext = path.extname(name)
  const stem = name.slice(0, name.length - ext.length)
  let candidate = path.join(dir, name)
  let n = 2
  while (existsSync(candidate)) candidate = path.join(dir, `${stem}-${n++}${ext}`)
  return candidate
}

/** Move a finished feature's backlog file to `finished/`; returns 1 when moved. */
function finishBacklogFile(root: string, feature: RoadmapFeature, warnings: string[]): number {
  const source = typeof feature.source === "string" ? feature.source.replace(/\\/g, "/") : undefined
  if (!source || !source.startsWith("docs/backlog/working/")) return 0
  const from = path.join(root, source)
  if (!existsSync(from)) return 0
  try {
    // Keep the release folder: working/1.8.6/x.md -> finished/1.8.6/x.md.
    const rel = path.posix.relative("docs/backlog/working", source)
    const releaseDir = path.posix.dirname(rel)
    const targetDir = releaseDir === "."
      ? path.join(root, "docs", "backlog", "finished")
      : path.join(root, "docs", "backlog", "finished", releaseDir)
    mkdirSync(targetDir, { recursive: true })
    const to = uniqueTarget(targetDir, path.posix.basename(rel))
    renameSync(from, to)
    // The move must not leave an empty `working/1.8.6/` behind: the release is
    // finished, not duplicated in the working archive.
    if (releaseDir !== ".") {
      try {
        if (readdirSync(path.dirname(from)).length === 0) rmdirSync(path.dirname(from))
      } catch {
        // A missing or non-empty folder is fine: another idea still lives there.
      }
    }
    const name = path.posix.basename(to)
    feature.source = releaseDir === "."
      ? `docs/backlog/finished/${name}`
      : `docs/backlog/finished/${releaseDir}/${name}`
    return 1
  } catch (error: any) {
    warnings.push(`could not move ${source} to docs/backlog/finished/: ${error?.message ?? error}`)
    return 0
  }
}

/**
 * Move a re-opened feature's backlog file back from `finished/` to `working/`;
 * returns 1 when moved. This is the exact inverse of {@link finishBacklogFile}:
 * a non-terminal status (`in_progress`/`planned`/`blocked`) must not leave the
 * ticket in the archive, or the provenance gate rejects the roadmap
 * (non-terminal features are required to point under `docs/backlog/working/`).
 *
 * The move preserves the file content byte-for-byte (rename, not copy) and
 * never overwrites an existing working copy silently: a collision is renamed
 * with `-2` and reported in `warnings`. A missing source is also a warning, not
 * an error — the reopen itself is still valid, the caller just cannot restore
 * the file.
 *
 * Exported because the audit re-open paths and the one-off trunk repair call
 * the same code path: manual roadmap edits are not a second implementation.
 */
export function reopenBacklogFile(root: string, feature: RoadmapFeature, warnings: string[]): number {
  const source = typeof feature.source === "string" ? feature.source.replace(/\\/g, "/") : undefined
  if (!source || !source.startsWith("docs/backlog/finished/")) return 0
  const from = path.join(root, source)
  if (!existsSync(from)) {
    warnings.push(`could not move ${source} back to docs/backlog/working/: the file is missing; the source is kept as-is`)
    return 0
  }
  try {
    // Keep the release folder: finished/1.8.6/x.md -> working/1.8.6/x.md.
    const rel = path.posix.relative("docs/backlog/finished", source)
    const releaseDir = path.posix.dirname(rel)
    const targetDir = releaseDir === "."
      ? path.join(root, "docs", "backlog", "working")
      : path.join(root, "docs", "backlog", "working", releaseDir)
    mkdirSync(targetDir, { recursive: true })
    const name = path.posix.basename(rel)
    if (existsSync(path.join(targetDir, name))) {
      warnings.push(`docs/backlog/working/${releaseDir === "." ? "" : `${releaseDir}/`}${name} already exists; the finished copy was moved to a unique name instead of overwriting it`)
    }
    const to = uniqueTarget(targetDir, name)
    renameSync(from, to)
    // Symmetric to finishBacklogFile: do not leave an empty finished release
    // folder behind when its last ticket goes back to work.
    if (releaseDir !== ".") {
      try {
        if (readdirSync(path.dirname(from)).length === 0) rmdirSync(path.dirname(from))
      } catch {
        // A missing or non-empty folder is fine: another archived ticket lives there.
      }
    }
    const moved = path.posix.basename(to)
    feature.source = releaseDir === "."
      ? `docs/backlog/working/${moved}`
      : `docs/backlog/working/${releaseDir}/${moved}`
    return 1
  } catch (error: any) {
    warnings.push(`could not move ${source} to docs/backlog/working/: ${error?.message ?? error}`)
    return 0
  }
}

export interface MarkDoneResult {
  ok: boolean
  /**
   * The item was moved to `merged` instead of `done`: no passing audit has
   * covered it yet. The caller should tell the user the audit is the next step.
   */
  deferred?: boolean
  /** Set when the terminal features were archived after the status write. */
  archived?: ArchiveResult
  warnings: string[]
  error?: string
}

export interface MarkReviewResult {
  ok: boolean
  /** The status or the review trail actually changed. */
  changed: boolean
  warnings: string[]
  error?: string
}

export interface SettleReviewsResult {
  /** Merged rows the audit accepted but could not promote (missing evidence). */
  held: string[]
  ok: boolean
  /** Ids promoted to `done` because the audit passed. */
  promoted: string[]
  /** Ids sent back to `in_progress` because the audit failed. */
  returned: string[]
  /**
   * Ids left `merged` because they carry no verify directive: there is nothing
   * to run, so a PASS says nothing about them. They are reported instead of
   * being promoted on a verdict that never touched them.
   */
  skipped: string[]
  archived?: ArchiveResult
  warnings: string[]
  error?: string
}

/** The review trail of a feature, if it ever entered review. */
export function reviewOf(feature: RoadmapFeature | undefined): FeatureReview | undefined {
  const value = feature?.review
  if (!value || typeof value !== "object") return undefined
  if (typeof (value as FeatureReview).started_at !== "string") return undefined
  return value as FeatureReview
}

/** True when the latest audit passed, so the item may become `done`. */
export function reviewPassed(feature: RoadmapFeature | undefined): boolean {
  return reviewOf(feature)?.audit?.ok === true
}

/** Batch verdicts that prove a merge was reviewed by the gate (or explicitly waived). */
const PROVEN_BATCH_STATUSES: ReadonlySet<FeatureReviewBatch["status"]> = new Set(["pass", "skipped", "waived"])

/** The batch-review evidence a row carries, if any. */
export function batchEvidenceOf(feature: RoadmapFeature | undefined): FeatureReviewBatch | undefined {
  const value = reviewOf(feature)?.batch
  if (!value || typeof value !== "object") return undefined
  const entry = value as FeatureReviewBatch
  if (typeof entry.status !== "string" || typeof entry.at !== "string" || typeof entry.reason !== "string") return undefined
  return entry
}

/** True when the row's merge carries proven batch-review evidence. */
export function batchEvidencePassed(feature: RoadmapFeature | undefined): boolean {
  const batch = batchEvidenceOf(feature)
  return batch !== undefined && PROVEN_BATCH_STATUSES.has(batch.status)
}

/**
 * The promotion gate over merged rows: which of them lack batch-review evidence.
 *
 * Only a REAL merge is held to it (`review.merged_sha` names the commit). A
 * legacy row normalized to `merged` never had a gate to run and is verified by
 * its own directives — holding it would reopen the whole finished archive for
 * evidence it could not have.
 */
export function batchEvidenceGate(features: readonly RoadmapFeature[]): {
  ok: boolean
  unproven: string[]
  reason: string
} {
  const realMerges = features.filter((feature) => {
    const sha = reviewOf(feature)?.merged_sha
    return typeof sha === "string" && sha.length > 0
  })
  const unproven = realMerges.filter((feature) => !batchEvidencePassed(feature)).map((feature) => feature.id)
  if (unproven.length === 0) return { ok: true, unproven: [], reason: "" }
  return {
    ok: false,
    unproven,
    reason:
      "no recorded batch-review verdict on the roadmap row; the merge ran without the gate. " +
      "Run `nocowboy roadmap waive-batch --apply` to record an explicit waiver for merges already proven in the trunk",
  }
}

function noteLine(audit: ReviewAudit): string {
  const first = audit.error?.trim().split("\n").filter(Boolean).at(-1)
  return `Completion audit FAILED at ${audit.at}${first ? `: ${first.slice(0, 300)}` : ""}`
}

/** Drop the failed verdict while keeping every other review field. */
function withoutFailedAudit(review: FeatureReview): Omit<FeatureReview, "audit" | "failed_at"> {
  const { audit: _audit, failed_at: _failed, ...rest } = review
  return rest
}

function appendFailNote(feature: RoadmapFeature, audit: ReviewAudit): void {
  const note = noteLine(audit)
  feature.notes = typeof feature.notes === "string" && feature.notes.trim() ? `${feature.notes}\n${note}` : note
}

/**
 * Move an item into `in_review`.
 *
 * This is the only status an implementation may write when it finishes: the
 * whole-roadmap audit has not seen the merged code yet. Idempotent — calling it
 * again while already in review preserves the original start time and trail.
 */
export function markFeatureInReview(root: string, id: string, at = new Date().toISOString()): MarkReviewResult {
  return locked(
    root,
    () => markFeatureInReviewUnlocked(root, id, at),
    () => ({ ok: false, changed: false, warnings: [] }),
  )
}

function markFeatureInReviewUnlocked(root: string, id: string, at: string): MarkReviewResult {
  const empty: MarkReviewResult = { ok: false, changed: false, warnings: [] }
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { ...empty, error: `${ACTIVE_ROADMAP_PATH} not found` }

  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ...empty, error: `${ACTIVE_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}` }
  }

  const feature = (active.features ?? []).find((item) => item?.id === id)
  if (!feature) return { ...empty, error: `feature "${id}" is not in ${ACTIVE_ROADMAP_PATH}` }
  if (feature.status === REVIEW_STATUS) return { ok: true, changed: false, warnings: [] }
  // The review already passed and the code is merged: never downgrade it back to
  // the reviewer stage.
  if (feature.status === MERGED_STATUS) return { ok: true, changed: false, warnings: [] }

  const previous = reviewOf(feature)
  feature.status = REVIEW_STATUS
  feature.review = {
    ...(previous?.failed_at ? { failed_at: previous.failed_at } : {}),
    attempts: (previous?.attempts ?? 0) + 1,
    started_at: at,
  }

  try {
    write(activePath, active)
  } catch (error: any) {
    return { ...empty, error: `could not update ${ACTIVE_ROADMAP_PATH}: ${error?.message ?? error}` }
  }
  return { ok: true, changed: true, warnings: [] }
}

/**
 * Move an item into merged: the code is in the trunk, completion-audit has not
 * accepted it. in_review means the ticket is still with the reviewer and its
 * branch is not merged, so the roadmap can never claim review for code that is
 * absent from the trunk. Idempotent.
 */
export function markFeatureMerged(
  root: string,
  id: string,
  at = new Date().toISOString(),
  mergedSha?: string,
): MarkReviewResult {
  return locked(
    root,
    () => markFeatureMergedUnlocked(root, id, at, mergedSha),
    () => ({ ok: false, changed: false, warnings: [] }),
  )
}

function markFeatureMergedUnlocked(
  root: string,
  id: string,
  at: string,
  mergedSha?: string,
): MarkReviewResult {
  const empty: MarkReviewResult = { ok: false, changed: false, warnings: [] }
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { ...empty, error: ACTIVE_ROADMAP_PATH + " not found" }

  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ...empty, error: ACTIVE_ROADMAP_PATH + " is not valid JSON: " + (error?.message ?? error) }
  }

  const feature = (active.features ?? []).find((item) => item?.id === id)
  if (!feature) return { ...empty, error: "feature " + id + " is not in " + ACTIVE_ROADMAP_PATH }
  const previous = reviewOf(feature)

  // Already merged: only backfill the proof, never rewrite the timestamps.
  if (feature.status === MERGED_STATUS) {
    if (!mergedSha || previous?.merged_sha === mergedSha) {
      if (remediationOf(feature)) {
        clearRemediation(feature)
        try {
          write(activePath, active)
        } catch {
          /* the merge itself is recorded; a stale plan is harmless */
        }
      }
      return { ok: true, changed: false, warnings: [] }
    }
    // A backfill claims a different commit is the merge. It is held to the same
    // complete-proof rule: the artifact must certify that commit, not any commit.
    const backfill = verifyMergeArtifact(root, id, { mergedSha })
    if (!backfill.ok) {
      return {
        ...empty,
        error:
          `refusing to backfill the merge commit for "${id}": no complete merge proof certifies ${mergedSha.slice(0, 12)}. ${backfill.error}`,
      }
    }
    feature.review = { ...(previous ?? { started_at: at }), merged_sha: mergedSha }
    clearRemediation(feature)
    try {
      write(activePath, active)
    } catch (error: any) {
      return { ...empty, error: "could not update " + ACTIVE_ROADMAP_PATH + ": " + (error?.message ?? error) }
    }
    return { ok: true, changed: true, warnings: [] }
  }

  // `merged` is a claim that the code is in the trunk. Without a recorded
  // merge-audit artifact naming the current HEAD and tree, this is only a
  // metadata edit — the exact divergence of 1.24.0. Refuse it before touching
  // the feature so a failed transition leaves the roadmap byte-identical.
  const proof = verifyMergeArtifact(root, id, mergedSha ? { mergedSha } : {})
  if (!proof.ok) {
    return {
      ...empty,
      error:
        `refusing to mark "${id}" merged: the merge has no complete proof (review + verify + merge). ` +
        `Only a real worktree finish may write that status. ${proof.error}`,
    }
  }

  feature.status = MERGED_STATUS
  // Keep the count across cycles; a feature that fails the audit again must not
  // restart at attempt 1 forever. The plan itself is cleared: the fix is in.
  const repair = remediationOf(feature)
  if (repair) setRemediationAttempts(feature, repair.attempts)
  clearRemediation(feature)
  feature.review = {
    ...(previous?.failed_at ? { failed_at: previous.failed_at } : {}),
    ...(previous?.started_at ? { started_at: previous.started_at } : { started_at: at }),
    merged_at: at,
    ...(mergedSha ? { merged_sha: mergedSha } : {}),
    attempts: previous?.attempts ?? 1,
  }

  try {
    write(activePath, active)
  } catch (error: any) {
    return { ...empty, error: "could not update " + ACTIVE_ROADMAP_PATH + ": " + (error?.message ?? error) }
  }
  return { ok: true, changed: true, warnings: [] }
}

/**
 * Record the batch-review verdict on one roadmap row.
 *
 * Called by the merge path immediately after the row becomes `merged`, because
 * `markFeatureMerged` rebuilds the review trail and would drop evidence written
 * before it. Idempotent: re-recording the same verdict is a no-op. It never
 * changes the status — evidence is not a lifecycle transition.
 */
export function recordBatchVerdict(
  root: string,
  id: string,
  verdict: FeatureReviewBatch,
  options: { clearFailedAudit?: boolean } = {},
): MarkReviewResult {
  return locked(
    root,
    () => recordBatchVerdictUnlocked(root, id, verdict, options),
    () => ({ ok: false, changed: false, warnings: [] }),
  )
}

function recordBatchVerdictUnlocked(
  root: string,
  id: string,
  verdict: FeatureReviewBatch,
  options: { clearFailedAudit?: boolean },
): MarkReviewResult {
  const empty: MarkReviewResult = { ok: false, changed: false, warnings: [] }
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { ...empty, error: `${ACTIVE_ROADMAP_PATH} not found` }

  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ...empty, error: `${ACTIVE_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}` }
  }

  const feature = (active.features ?? []).find((item) => item?.id === id)
  if (!feature) return { ...empty, error: `feature "${id}" is not in ${ACTIVE_ROADMAP_PATH}` }
  const previous = reviewOf(feature)
  const current = previous?.batch
  if (
    current &&
    current.status === verdict.status &&
    current.reason === verdict.reason &&
    (current.batchId ?? "") === (verdict.batchId ?? "")
  ) {
    return { ok: true, changed: false, warnings: [] }
  }
  const base = previous ?? { started_at: verdict.at }
  // A waiver clears the failed VERDICT but not the failure note: the next audit
  // must re-run the directives and decide honestly. Keeping `audit.ok=false`
  // would classify the row as rework and redo code already in the trunk.
  feature.review = {
    ...(options.clearFailedAudit ? withoutFailedAudit(base) : base),
    batch: verdict,
  }
  try {
    write(activePath, active)
  } catch (error: any) {
    return { ...empty, error: `could not update ${ACTIVE_ROADMAP_PATH}: ${error?.message ?? error}` }
  }
  return { ok: true, changed: true, warnings: [] }
}

/**
 * Return a `merged` item to `in_progress` when the merge it claims cannot be
 * proven.
 *
 * `reconcile` only marks an item merged when its task branch actually landed
 * in the trunk, but a crash-recovery bug could claim a merge for a branch that
 * never carried a commit (the branch was still at its base, which is already
 * an ancestor of HEAD). Sending such an item back is safe: it keeps its review
 * trail, gains a note with the reason, and the conductor resumes the work
 * instead of auditing an empty stage. A real merged item (a branch with its
 * own commits, or no branch left after a successful finish) is untouched.
 */
export function markFeatureInProgress(
  root: string,
  id: string,
  reason: string,
  at = new Date().toISOString(),
): MarkReviewResult {
  return locked(
    root,
    () => markFeatureInProgressUnlocked(root, id, reason, at),
    () => ({ ok: false, changed: false, warnings: [] }),
  )
}

function markFeatureInProgressUnlocked(
  root: string,
  id: string,
  reason: string,
  at: string,
): MarkReviewResult {
  const empty: MarkReviewResult = { ok: false, changed: false, warnings: [] }
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { ...empty, error: ACTIVE_ROADMAP_PATH + " not found" }

  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ...empty, error: ACTIVE_ROADMAP_PATH + " is not valid JSON: " + (error?.message ?? error) }
  }

  const feature = (active.features ?? []).find((item) => item?.id === id)
  if (!feature) return { ...empty, error: "feature " + id + " is not in " + ACTIVE_ROADMAP_PATH }
  if (feature.status !== MERGED_STATUS) return { ok: true, changed: false, warnings: [] }

  const previous = reviewOf(feature)
  feature.status = "in_progress"
  feature.review = {
    ...(previous?.started_at ? { started_at: previous.started_at } : { started_at: at }),
    ...(previous?.failed_at ? { failed_at: previous.failed_at } : {}),
    ...(previous?.attempts !== undefined ? { attempts: previous.attempts } : {}),
    ...(previous?.audit ? { audit: previous.audit } : {}),
  }
  const note = `Merge proof missing at ${at}: ${reason}`
  feature.notes = typeof feature.notes === "string" && feature.notes.trim() ? `${feature.notes}\n${note}` : note

  try {
    write(activePath, active)
  } catch (error: any) {
    return { ...empty, error: "could not update " + ACTIVE_ROADMAP_PATH + ": " + (error?.message ?? error) }
  }
  return { ok: true, changed: true, warnings: [] }
}

/**
 * Restore a row to `merged` when its recorded commit is PROVEN in the trunk.
 *
 * This is the repair path, not a general status writer: a completion-audit
 * demotion (or a crashed run) can leave a row out of `merged` although its code
 * is in `HEAD`. `markFeatureMerged` would demand the full v2 merge artifact
 * again, which legacy rows never had — a catch-22 that blocked the very repair.
 * The caller MUST have verified trunk ancestry (`git merge-base --is-ancestor
 * <merged_sha> HEAD`) and prints that proof; the restored row carries a note so
 * the transition is visible in the plan's own history.
 *
 * Refuses a missing `mergedSha`: without a commit there is nothing to prove.
 */
export function restoreMerged(
  root: string,
  id: string,
  mergedSha: string,
  reason: string,
  at = new Date().toISOString(),
): MarkReviewResult {
  return locked(
    root,
    () => restoreMergedUnlocked(root, id, mergedSha, reason, at),
    () => ({ ok: false, changed: false, warnings: [] }),
  )
}

function restoreMergedUnlocked(
  root: string,
  id: string,
  mergedSha: string,
  reason: string,
  at: string,
): MarkReviewResult {
  const empty: MarkReviewResult = { ok: false, changed: false, warnings: [] }
  const sha = mergedSha.trim()
  if (!sha) return { ...empty, error: `refusing to restore "${id}": no merged commit to prove` }
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { ...empty, error: `${ACTIVE_ROADMAP_PATH} not found` }

  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ...empty, error: `${ACTIVE_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}` }
  }

  const feature = (active.features ?? []).find((item) => item?.id === id)
  if (!feature) return { ...empty, error: `feature "${id}" is not in ${ACTIVE_ROADMAP_PATH}` }
  if (normalizeStatus(feature.status) === MERGED_STATUS) return { ok: true, changed: false, warnings: [] }

  const previous = reviewOf(feature)
  feature.status = MERGED_STATUS
  // The failed verdict belonged to the state before the restore: the next audit
  // re-runs the directives. The failure text survives in `notes`.
  const restored = previous ?? { started_at: at }
  feature.review = {
    ...withoutFailedAudit(restored),
    merged_sha: sha,
    ...(previous?.merged_at ? { merged_at: previous.merged_at } : { merged_at: at }),
  }
  const note = `restored merged at ${at}: ${reason} (commit ${sha.slice(0, 12)} is in HEAD)`
  feature.notes = typeof feature.notes === "string" && feature.notes.trim() ? `${feature.notes}\n${note}` : note
  try {
    write(activePath, active)
  } catch (error: any) {
    return { ...empty, error: `could not update ${ACTIVE_ROADMAP_PATH}: ${error?.message ?? error}` }
  }
  return { ok: true, changed: true, warnings: [] }
}

/**
 * True when the row is `merged` with a FAILED audit verdict — the definition of
 * rework (`RoadmapSummary.rework`). Starting such an item must requeue it so the
 * normal review lifecycle can run. A merged row that merely lacks proof (a false
 * merge) is NOT rework: `reconcile` owns it and returns it to the queue itself.
 */
export function auditFailedFor(root: string, id: string): boolean {
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return false
  try {
    const active = read(activePath)
    const feature = (active.features ?? []).find((item) => item?.id === id)
    return reviewOf(feature)?.audit?.ok === false
  } catch {
    return false
  }
}

/**
 * Put an `in_progress`/`in_review`/`merged` row back in the queue as `planned`.
 *
 * Used by the in-flight repair: a status row with no worktree is not work in
 * flight (a demoted audit row, a dead start, an aborted worktree). Resetting it
 * to `planned` lets the slot pool claim it again and provision a real worktree,
 * instead of letting it consume a slot forever.
 */
export function requeueFeature(root: string, id: string, reason: string, at = new Date().toISOString()): MarkReviewResult {
  return locked(
    root,
    () => requeueFeatureUnlocked(root, id, reason, at),
    () => ({ ok: false, changed: false, warnings: [] }),
  )
}

function requeueFeatureUnlocked(root: string, id: string, reason: string, at: string): MarkReviewResult {
  const empty: MarkReviewResult = { ok: false, changed: false, warnings: [] }
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { ...empty, error: `${ACTIVE_ROADMAP_PATH} not found` }

  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ...empty, error: `${ACTIVE_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}` }
  }

  const feature = (active.features ?? []).find((item) => item?.id === id)
  if (!feature) return { ...empty, error: `feature "${id}" is not in ${ACTIVE_ROADMAP_PATH}` }
  const status = normalizeStatus(feature.status)
  // `merged` is included: starting rework on a failed-audit item must leave the
  // merged state before the normal review lifecycle can run.
  if (status !== "in_progress" && status !== REVIEW_STATUS && status !== MERGED_STATUS) {
    return { ok: true, changed: false, warnings: [] }
  }

  feature.status = "planned"
  const note = `requeued at ${at}: ${reason}`
  feature.notes = typeof feature.notes === "string" && feature.notes.trim() ? `${feature.notes}\n${note}` : note
  try {
    write(activePath, active)
  } catch (error: any) {
    return { ...empty, error: `could not update ${ACTIVE_ROADMAP_PATH}: ${error?.message ?? error}` }
  }
  return { ok: true, changed: true, warnings: [] }
}

/**
 * Move an item to `blocked` with the exact finding that exhausted its review
 * budget.
 *
 * The item pipeline owns the review budget: one initial review and one fix +
 * re-review. A second REJECTED verdict is not retried a third time — the
 * harness blocks the item with the reviewer's finding so a human acts on
 * evidence instead of burning another full cycle. Idempotent: an already
 * blocked row keeps its first finding, and a merged/done row is refused so a
 * proof cannot be downgraded by a late verdict.
 */
export function markFeatureBlocked(
  root: string,
  id: string,
  finding: string,
  at = new Date().toISOString(),
): MarkReviewResult {
  return locked(
    root,
    () => markFeatureBlockedUnlocked(root, id, finding, at),
    () => ({ ok: false, changed: false, warnings: [] }),
  )
}

function markFeatureBlockedUnlocked(
  root: string,
  id: string,
  finding: string,
  at: string,
): MarkReviewResult {
  const empty: MarkReviewResult = { ok: false, changed: false, warnings: [] }
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { ...empty, error: `${ACTIVE_ROADMAP_PATH} not found` }

  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ...empty, error: `${ACTIVE_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}` }
  }

  const feature = (active.features ?? []).find((item) => item?.id === id)
  if (!feature) return { ...empty, error: `feature ${id} is not in ${ACTIVE_ROADMAP_PATH}` }
  if (feature.status === "blocked") return { ok: true, changed: false, warnings: [] }
  if (feature.status === MERGED_STATUS || feature.status === "done") {
    return { ...empty, changed: false, error: `"${id}" is ${feature.status}; merged or done work cannot be blocked` }
  }

  const previous = reviewOf(feature)
  feature.status = "blocked"
  feature.review = {
    ...(previous?.started_at ? { started_at: previous.started_at } : { started_at: at }),
    ...(previous?.merged_at ? { merged_at: previous.merged_at } : {}),
    ...(previous?.merged_sha ? { merged_sha: previous.merged_sha } : {}),
    ...(previous?.failed_at ? { failed_at: previous.failed_at } : {}),
    ...(previous?.attempts !== undefined ? { attempts: previous.attempts } : {}),
    ...(previous?.audit ? { audit: previous.audit } : {}),
  }
  const note = `BLOCKED at ${at}: ${finding}`
  feature.notes = typeof feature.notes === "string" && feature.notes.trim() ? `${feature.notes}\n${note}` : note

  try {
    write(activePath, active)
  } catch (error: any) {
    return { ...empty, error: `could not update ${ACTIVE_ROADMAP_PATH}: ${error?.message ?? error}` }
  }
  return { ok: true, changed: true, warnings: [] }
}

/** Current status of one active feature, used by the finish gate. */
export function readFeatureStatus(root: string, id: string): string | undefined {
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return undefined
  try {
    const active = read(activePath)
    return (active.features ?? []).find((item) => item?.id === id)?.status
  } catch {
    return undefined
  }
}

/**
 * One-time migration from the single-status lifecycle to the two-status one.
 *
 * Before status_model 2, in_review meant merged work awaiting completion-audit. The new
 * model uses merged for that state and in_review for the reviewer stage, so a
 * legacy roadmap is converted once. A roadmap that already carries the marker
 * is untouched.
 */
export function migrateStatusModel(
  root: string,
  at = new Date().toISOString(),
  options: { timeoutMs?: number } = {},
): {
  ok: boolean
  migrated: string[]
  warnings: string[]
  error?: string
} {
  return locked(
    root,
    () => migrateStatusModelUnlocked(root, at),
    () => ({ ok: false, migrated: [], warnings: [] }),
    options,
  )
}

function migrateStatusModelUnlocked(root: string, at: string): {
  ok: boolean
  migrated: string[]
  warnings: string[]
  error?: string
} {
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { ok: true, migrated: [], warnings: [] }
  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ok: false, migrated: [], warnings: [], error: ACTIVE_ROADMAP_PATH + " is not valid JSON: " + (error?.message ?? error) }
  }
  if (active.status_model === 2) return { ok: true, migrated: [], warnings: [] }

  const migrated: string[] = []
  for (const feature of active.features ?? []) {
    if (feature?.status !== REVIEW_STATUS) continue
    const previous = reviewOf(feature)
    feature.status = MERGED_STATUS
    feature.review = {
      ...(previous?.failed_at ? { failed_at: previous.failed_at } : {}),
      started_at: previous?.started_at ?? at,
      merged_at: previous?.merged_at ?? previous?.started_at ?? at,
      ...(previous?.attempts !== undefined ? { attempts: previous.attempts } : {}),
      ...(previous?.audit ? { audit: previous.audit } : {}),
    }
    migrated.push(feature.id)
  }
  active.status_model = 2
  try {
    write(activePath, active)
  } catch (error: any) {
    return { ok: false, migrated: [], warnings: [], error: "could not update " + ACTIVE_ROADMAP_PATH + ": " + (error?.message ?? error) }
  }
  return { ok: true, migrated, warnings: [] }
}

export interface NormalizeReviewResult {
  ok: boolean
  /** Active `done` items that had no passing audit and were moved to merged. */
  corrected: string[]
  warnings: string[]
  error?: string
}

/**
 * Refuse to let a hand-edited `done` skip the review lifecycle.
 *
 * An agent (or a human) can edit docs/roadmap.json directly. Before the audit
 * verifies anything, every active `done` without a passing review is moved to
 * `merged`: its verify directives then run in this audit, PASS promotes it
 * legitimately, and FAIL returns it to `in_progress`. Finished history is not
 * touched — it was completed before the review trail existed.
 */
export function normalizeUnreviewedDone(root: string, at = new Date().toISOString()): NormalizeReviewResult {
  return locked(
    root,
    () => normalizeUnreviewedDoneUnlocked(root, at),
    () => ({ ok: false, corrected: [], warnings: [] }),
  )
}

function normalizeUnreviewedDoneUnlocked(root: string, at: string): NormalizeReviewResult {
  const empty: NormalizeReviewResult = { ok: false, corrected: [], warnings: [] }
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { ...empty, error: `${ACTIVE_ROADMAP_PATH} not found` }

  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ...empty, error: `${ACTIVE_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}` }
  }

  const corrected: string[] = []
  for (const feature of active.features ?? []) {
    if (feature?.status !== "done" || reviewPassed(feature)) continue
    const previous = reviewOf(feature)
    feature.status = MERGED_STATUS
    feature.review = {
      ...(previous?.failed_at ? { failed_at: previous.failed_at } : {}),
      attempts: (previous?.attempts ?? 0) + 1,
      started_at: previous?.started_at ?? at,
      merged_at: at,
    }
    corrected.push(feature.id)
  }
  if (corrected.length === 0) return { ok: true, corrected: [], warnings: [] }

  try {
    write(activePath, active)
  } catch (error: any) {
    return { ...empty, error: `could not update ${ACTIVE_ROADMAP_PATH}: ${error?.message ?? error}` }
  }
  return {
    ok: true,
    corrected,
    warnings: corrected.map((id) => `"${id}" was done without a passing audit; moved to merged`),
  }
}

/**
 * Apply the result of completion-audit to every item currently merged.
 *
 * PASS  — the item's verify directives ran in the merged trunk, so it becomes
 *         `done`, gets the audit record, and is archived.
 * FAIL  — the item is NOT complete: it goes back to `in_progress` with the
 *         failure in its trail and notes, so the conductor resumes it.
 */
export function settleReviews(
  root: string,
  audit: ReviewAudit,
  options?: Parameters<typeof settleReviewsUnlocked>[2],
): SettleReviewsResult {
  return locked(
    root,
    () => settleReviewsUnlocked(root, audit, options),
    () => ({ ok: false, held: [], promoted: [], returned: [], skipped: [], warnings: [] }),
  )
}

function settleReviewsUnlocked(
  root: string,
  audit: ReviewAudit,
  options?: {
    returnOnly?: string[]
    /**
     * Items whose merge proof failed. Even a passing verifier may not promote
     * them: their commit is not in the audited trunk, so `done` would claim
     * code that is not there. They go back to `in_progress`.
     */
    reject?: string[]
    /** Settle only these merged ids; every other row is untouched. */
    only?: string[]
    /**
     * Winners of the audit whose promotion evidence is missing (no batch-review
     * verdict recorded at merge). They stay `merged` — the code is in the trunk
     * and only the evidence is absent — and are reported as `held` instead of
     * being turned into rework.
     */
    hold?: string[]
    /**
     * Whether a PASS promotes merged rows to done. Scoped (boundary) audits
     * pass `false`: they record the verdict on the in-scope rows and leave the
     * status `merged` — only a full completion audit promotes.
     */
    promote?: boolean
    /**
     * Whether a passing settle archives terminal rows. A wave settles one
     * feature at a time and archives at its own checkpoints, so it passes
     * `false` here and pays for one archive per checkpoint instead of per row.
     */
    archive?: boolean
  },
): SettleReviewsResult {
  const empty: SettleReviewsResult = { ok: false, held: [], promoted: [], returned: [], skipped: [], warnings: [] }
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { ...empty, error: `${ACTIVE_ROADMAP_PATH} not found` }

  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ...empty, error: `${ACTIVE_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}` }
  }

  const reviewed = (active.features ?? []).filter((feature) => normalizeStatus(feature?.status) === MERGED_STATUS)
  if (reviewed.length === 0) return { ok: true, held: [], promoted: [], returned: [], skipped: [], warnings: [] }
  const promote = options?.promote !== false
  const only = options?.only
  const candidates = only ? reviewed.filter((feature) => only.includes(feature.id)) : reviewed
  if (candidates.length === 0) return { ok: true, held: [], promoted: [], returned: [], skipped: [], warnings: [] }

  const promoted: string[] = []
  const returned: string[] = []
  const held: string[] = []
  const skipped: string[] = []
  const warnings: string[] = []
  for (const feature of candidates) {
    const previous = reviewOf(feature)
    const review: FeatureReview = {
      ...(previous ?? { started_at: audit.at }),
      audit,
    }
    if (audit.ok && promote && !options?.reject?.includes(feature.id)) {
      // `done` claims the proof ran. A row with no directive has no proof to
      // run, so a whole-sweep PASS must not promote it: that would turn "never
      // checked" into "verified" — the hole that let 29 % of an archive ship
      // with no gate at all. The row stays `merged` and is reported.
      const directives = Array.isArray(feature.verify) ? feature.verify.length : 0
      if (directives === 0) {
        skipped.push(feature.id)
        warnings.push(`${feature.id}: not promoted — merged without a verify directive (nothing was audited)`)
      } else if (options?.hold?.includes(feature.id)) {
        // Accepted by the audit, but the merge carries no batch-review verdict.
        // The code is already in the trunk, so this is not rework: the row waits
        // for an explicit waiver once its merge is proven in the trunk.
        held.push(feature.id)
        warnings.push(
          `${feature.id}: not promoted — no batch-review verdict recorded at merge; ` +
            "run `nocowboy roadmap waive-batch --apply` to record an explicit waiver",
        )
      } else {
        feature.status = "done"
        clearRemediation(feature)
        clearRemediationAttempts(feature)
        review.completed_at = audit.at
        promoted.push(feature.id)
      }
    } else if (audit.ok && !promote) {
      // Scoped PASS: record the early signal on the in-scope rows only. The
      // status deliberately stays `merged` — `done` still requires a full sweep.
    } else if (audit.ok || !options?.returnOnly || options.returnOnly.includes(feature.id)) {
      // A failing merged item usually stays `merged`: its code is in the trunk,
      // so it is rework, not a new start. Writing `in_progress` here is what let
      // 30 audit failures become 30 free-floating in-flight rows, which the slot
      // pool then adopted and could never refill. `Autopilot` schedules merged
      // rows whose latest audit failed as rework; only a claim opens a worktree.
      //
      // The exception is a FALSE merge (`reject`): the commit is not in the
      // trunk, so the work genuinely has to happen again. It re-enters the queue
      // as `planned` (the pool provisions it) — never as `in_progress`, which
      // would be a status row with no worktree.
      if (options?.reject?.includes(feature.id)) {
        feature.status = "planned"
        reopenBacklogFile(root, feature, warnings)
      }
      review.failed_at = audit.at
      returned.push(feature.id)
      if (audit.ok) {
        const note = `Merge proof failed at ${audit.at}: merged_sha is not in the audited trunk`
        feature.notes = typeof feature.notes === "string" && feature.notes.trim() ? `${feature.notes}\n${note}` : note
      } else {
        appendFailNote(feature, audit)
      }
    }
    // else: the audit failed on a DIFFERENT (done) feature; keep this good item
    // merged so a later passing audit promotes it without re-work.
    feature.review = review
  }

  try {
    write(activePath, active)
  } catch (error: any) {
    return { ...empty, error: `could not update ${ACTIVE_ROADMAP_PATH}: ${error?.message ?? error}` }
  }

  // Only a promoting (full) PASS archives: a scoped PASS moved nothing.
  const archived = audit.ok && promote && options?.archive !== false ? archiveTerminalFeatures(root) : undefined
  if (archived && !archived.ok) warnings.push(`roadmap archive failed: ${archived.error ?? "unknown error"}`)
  if (archived) warnings.push(...archived.warnings)
  return {
    ok: true,
    promoted,
    returned,
    held,
    skipped,
    ...(archived ? { archived } : {}),
    warnings,
  }
}

export interface ReopenResult {
  ok: boolean
  reopened: string[]
  warnings: string[]
  error?: string
}

/**
 * Re-open DONE features that the whole-roadmap audit found broken: their verify
 * directive no longer passes. They move back to the ACTIVE roadmap as `planned`
 * with the failure in `notes`, so the conductor schedules a fix.
 *
 * Without this, a failing done feature never becomes work — the audit just
 * re-bounces every in-review item on each run (the loop users see when a merge
 * regresses an already-finished feature, e.g. a bundle budget).
 */
export function reopenFeatures(
  root: string,
  ids: string[],
  reason: string,
  at = new Date().toISOString(),
  plans?: Map<string, RemediationPlan>,
): ReopenResult {
  return locked(
    root,
    () => reopenFeaturesUnlocked(root, ids, reason, at, plans),
    () => ({ ok: false, reopened: [], warnings: [] }),
  )
}

function reopenFeaturesUnlocked(
  root: string,
  ids: string[],
  reason: string,
  at: string,
  plans?: Map<string, RemediationPlan>,
): ReopenResult {
  const result: ReopenResult = { ok: true, reopened: [], warnings: [] }
  if (ids.length === 0) return result
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { ...result, ok: false, error: `${ACTIVE_ROADMAP_PATH} not found` }

  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ...result, ok: false, error: `${ACTIVE_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}` }
  }
  const finishedPath = path.join(root, FINISHED_ROADMAP_PATH)
  let finished: RoadmapFile | undefined
  if (existsSync(finishedPath)) {
    try {
      finished = read(finishedPath)
    } catch (error: any) {
      return { ...result, ok: false, error: `${FINISHED_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}` }
    }
  }

  const wanted = new Set(ids)
  const activeIds = new Set((active.features ?? []).map((feature) => feature.id))
  const revived: RoadmapFeature[] = []
  const keptFinished: RoadmapFeature[] = []
  const note = `Completion audit FAILED — re-opened for a fix: ${reason.trim().slice(0, 300)}`
  const revive = (feature: RoadmapFeature) => {
    const plan = plans?.get(feature.id)
    if (plan && (escalationPendingOf(feature) || escalatedAtOf(feature))) {
      // Already escalated: keep the row blocked and the marker intact.
      feature.status = "blocked"
    } else if (plan) {
      const previous = remediationOf(feature)?.attempts ?? remediationAttempts(feature)
      const record = remediationRecord(plan, previous, at)
      setRemediation(feature, record)
      if (plan.kind === "human") {
        // A human cause is not retried: block and record the escalation once.
        feature.status = "blocked"
        markEscalationPending(feature, { kind: "human", severity: "P0", at, attempts: record.attempts })
        const blocked = `COMPLETION AUDIT stopped on a human cause — escalated (P0): ${plan.reason}`
        feature.notes = typeof feature.notes === "string" && feature.notes.trim() ? `${feature.notes}\n${blocked}` : blocked
      } else if (remediationExhausted(record)) {
        feature.status = "blocked"
        markEscalationPending(feature, { kind: "machine", severity: "P1", at, attempts: record.attempts })
        const blocked = `COMPLETION AUDIT failed ${record.attempts} times — escalated (P1) for a human decision: ${plan.reason}`
        feature.notes = typeof feature.notes === "string" && feature.notes.trim() ? `${feature.notes}\n${blocked}` : blocked
      } else {
        feature.status = "in_progress"
      }
    } else {
      feature.status = "planned"
      clearRemediation(feature)
    }
    delete (feature as any).review
    feature.notes = typeof feature.notes === "string" && feature.notes.trim() ? `${feature.notes}\n${note}` : note
    // The item leaves the archive, so its ticket leaves finished/ too.
    reopenBacklogFile(root, feature, result.warnings)
    result.reopened.push(feature.id)
  }

  for (const feature of finished?.features ?? []) {
    if (!feature?.id || !wanted.has(feature.id) || activeIds.has(feature.id)) {
      keptFinished.push(feature)
      continue
    }
    revive(feature)
    revived.push(feature)
    activeIds.add(feature.id)
  }
  // A done feature may still be in the active file (not archived yet).
  for (const feature of active.features ?? []) {
    if (feature?.id && wanted.has(feature.id) && feature.status === "done" && !result.reopened.includes(feature.id)) {
      revive(feature)
    }
  }
  if (result.reopened.length === 0) return result

  if (revived.length > 0) active.features = [...(active.features ?? []), ...revived]
  try {
    write(activePath, active)
  } catch (error: any) {
    return { ...result, ok: false, error: `could not update ${ACTIVE_ROADMAP_PATH}: ${error?.message ?? error}` }
  }
  if (finished && keptFinished.length !== (finished.features ?? []).length) {
    try {
      write(finishedPath, { ...finished, features: keptFinished })
    } catch (error: any) {
      return { ...result, ok: false, error: `could not update ${FINISHED_ROADMAP_PATH}: ${error?.message ?? error}` }
    }
  }
  return result
}

/**
 * Stamp `escalated_at` on the rows whose escalation was actually filed.
 *
 * The data half of ADR-024: `audit.ts` performs the tool call, this function
 * records it under the trunk lock. Without the stamp, every audit wave would
 * re-file the same escalation.
 */
export function markEscalatedInRoadmap(
  root: string,
  stamped: Array<{ id: string; at: string; escalationId?: string }>,
): { ok: boolean; updated: string[]; error?: string } {
  if (stamped.length === 0) return { ok: true, updated: [] }
  return locked(
    root,
    () => markEscalatedUnlocked(root, stamped),
    () => ({ ok: false, updated: [] }),
  )
}

function markEscalatedUnlocked(
  root: string,
  stamped: Array<{ id: string; at: string; escalationId?: string }>,
): { ok: boolean; updated: string[]; error?: string } {
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { ok: false, updated: [], error: `${ACTIVE_ROADMAP_PATH} not found` }
  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ok: false, updated: [], error: `${ACTIVE_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}` }
  }
  const byId = new Map(stamped.map((entry) => [entry.id, entry]))
  const updated: string[] = []
  for (const feature of active.features ?? []) {
    const entry = feature?.id ? byId.get(feature.id) : undefined
    if (!entry) continue
    markEscalated(feature, entry.at, entry.escalationId)
    // `review.audit` is the evidence behind the escalation: keep it.
    updated.push(entry.id)
  }
  if (updated.length === 0) return { ok: true, updated: [] }
  try {
    write(activePath, active)
  } catch (error: any) {
    return { ok: false, updated: [], error: `could not update ${ACTIVE_ROADMAP_PATH}: ${error?.message ?? error}` }
  }
  return { ok: true, updated }
}

/**
 * Attach a repair plan to features already in the active roadmap (the merged
 * items returned to in_progress by the audit). `reopenFeatures` handles the
 * archived done features; this is the other half of the same failure.
 */
export function attachRemediation(
  root: string,
  ids: string[],
  plans: Map<string, RemediationPlan>,
  at = new Date().toISOString(),
): { ok: boolean; updated: string[]; warnings: string[]; error?: string } {
  if (ids.length === 0) return { ok: true, updated: [], warnings: [] }
  return locked(
    root,
    () => attachRemediationUnlocked(root, ids, plans, at),
    () => ({ ok: false, updated: [], warnings: [] }),
  )
}

function attachRemediationUnlocked(
  root: string,
  ids: string[],
  plans: Map<string, RemediationPlan>,
  at: string,
): { ok: boolean; updated: string[]; warnings: string[]; error?: string } {
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) {
    return { ok: false, updated: [], warnings: [], error: `${ACTIVE_ROADMAP_PATH} not found` }
  }
  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return {
      ok: false,
      updated: [],
      warnings: [],
      error: `${ACTIVE_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}`,
    }
  }
  const wanted = new Set(ids)
  const updated: string[] = []
  const warnings: string[] = []
  for (const feature of active.features ?? []) {
    if (!feature?.id || !wanted.has(feature.id)) continue
    const plan = plans.get(feature.id)
    if (!plan) continue
    // An escalated row is terminal for the harness until a human re-arms it:
    // a later audit wave must not bump its attempts or replace the marker.
    if (escalationPendingOf(feature) || escalatedAtOf(feature)) continue
    const previous = remediationOf(feature)?.attempts ?? remediationAttempts(feature)
    const record = remediationRecord(plan, previous, at)
    setRemediation(feature, record)
    // Attaching a plan is bookkeeping, not a lifecycle transition. The status
    // was already decided by `settleReviews`: a failing merged item stays
    // `merged` (rework via the pool) and a false merge is `planned`. Writing
    // `in_progress` here is the second half of the PM4 demotion bug — it turned
    // every returned item into a worktree-less in-flight row.
    if (plan.kind === "human") {
      feature.status = "blocked"
      markEscalationPending(feature, { kind: "human", severity: "P0", at, attempts: record.attempts })
      const blocked = `COMPLETION AUDIT stopped on a human cause — escalated (P0): ${plan.reason}`
      feature.notes = typeof feature.notes === "string" && feature.notes.trim() ? `${feature.notes}\n${blocked}` : blocked
      reopenBacklogFile(root, feature, warnings)
    } else if (remediationExhausted(record)) {
      feature.status = "blocked"
      markEscalationPending(feature, { kind: "machine", severity: "P1", at, attempts: record.attempts })
      const blocked = `COMPLETION AUDIT failed ${record.attempts} times — escalated (P1) for a human decision: ${plan.reason}`
      feature.notes = typeof feature.notes === "string" && feature.notes.trim() ? `${feature.notes}\n${blocked}` : blocked
      // A blocked item is non-terminal again: keep its ticket in working/.
      reopenBacklogFile(root, feature, warnings)
    }
    updated.push(feature.id)
  }
  if (updated.length === 0) return { ok: true, updated: [], warnings: [] }
  try {
    write(activePath, active)
  } catch (error: any) {
    return {
      ok: false,
      updated: [],
      warnings,
      error: `could not update ${ACTIVE_ROADMAP_PATH}: ${error?.message ?? error}`,
    }
  }
  return { ok: true, updated, warnings }
}

/**
 * Mark one feature `done` and archive it through the same path a finished
 * worktree uses: write the terminal status to `docs/roadmap.json`, then call
 * `archiveTerminalFeatures`, which moves it to `docs/roadmap-finished.json` and
 * finishes its backlog file. This is the action behind the sidebar's explicit
 * "mark done" — it must never be a local signal that only hides the row.
 *
 * An already-terminal active feature is archived as-is; the duplicate-id case
 * is handled by `archiveTerminalFeatures` (drop the active copy with a warning).
 */
export function markFeatureDone(root: string, id: string): MarkDoneResult {
  return locked(
    root,
    () => markFeatureDoneUnlocked(root, id),
    () => ({ ok: false, warnings: [] }),
  )
}

function markFeatureDoneUnlocked(root: string, id: string): MarkDoneResult {
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) {
    return { ok: false, warnings: [], error: `${ACTIVE_ROADMAP_PATH} not found` }
  }

  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ok: false, warnings: [], error: `${ACTIVE_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}` }
  }

  const feature = (active.features ?? []).find((item) => item?.id === id)
  if (!feature) {
    return { ok: false, warnings: [], error: `feature "${id}" is not in ${ACTIVE_ROADMAP_PATH}` }
  }

  let deferred = false
  if (!TERMINAL_STATUSES.has(String(feature.status))) {
    // The audit is the gate, not a formality after the fact. Without a passing
    // audit covering this item, "done" would be a false positive, so the item is
    // sent to `merged` — but only when a recorded merge-audit artifact proves
    // the code is actually in the trunk. A direct status write is not a merge.
    if (!reviewPassed(feature)) {
      const merged = markFeatureMerged(root, id)
      if (!merged.ok) return { ok: false, warnings: merged.warnings, error: merged.error }
      deferred = true
    } else {
      feature.status = "done"
      try {
        write(activePath, active)
      } catch (error: any) {
        return { ok: false, warnings: [], error: `could not update ${ACTIVE_ROADMAP_PATH}: ${error?.message ?? error}` }
      }
    }
  }

  const archived = archiveTerminalFeatures(root)
  return {
    ok: archived.ok,
    ...(deferred ? { deferred: true } : {}),
    archived,
    warnings: archived.warnings,
    ...(archived.error ? { error: archived.error } : {}),
  }
}

/**
 * Move every terminal feature out of `docs/roadmap.json` into
 * `docs/roadmap-finished.json` (and its backlog file from `working/` to
 * `finished/`). Safe to run at any time; a no-op when nothing is terminal.
 *
 * `create` makes the archive file exist even when the active plan has no
 * terminal feature yet. The roadmap run calls it on start, so every project
 * gets the two-file layout on the first "finish roadmap" instead of keeping
 * finished work in the active file forever.
 */
export function archiveTerminalFeatures(root: string, options: { create?: boolean } = {}): ArchiveResult {
  return locked(
    root,
    () => archiveTerminalFeaturesUnlocked(root, options),
    () => ({ ok: false, moved: 0, backlogFilesMoved: 0, warnings: [] }),
  )
}

function archiveTerminalFeaturesUnlocked(root: string, options: { create?: boolean } = {}): ArchiveResult {
  const empty: ArchiveResult = { ok: false, moved: 0, backlogFilesMoved: 0, warnings: [] }
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { ...empty, error: `${ACTIVE_ROADMAP_PATH} not found` }

  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ...empty, error: `${ACTIVE_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}` }
  }

  const finishedPath = path.join(root, FINISHED_ROADMAP_PATH)
  let finished: RoadmapFile = { versions: [], features: [] }
  if (existsSync(finishedPath)) {
    try {
      finished = read(finishedPath)
    } catch (error: any) {
      return { ...empty, error: `${FINISHED_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}` }
    }
  }

  const terminal = (active.features ?? []).filter((feature) => TERMINAL_STATUSES.has(String(feature.status)))
  const create = options.create === true && !existsSync(finishedPath)
  if (terminal.length === 0 && !create) {
    return { ok: true, moved: 0, backlogFilesMoved: 0, warnings: [] }
  }

  const warnings: string[] = []
  let backlogFilesMoved = 0
  const finishedFeatures = [...(finished.features ?? [])]
  const finishedIds = new Set(finishedFeatures.map((feature) => feature.id))
  for (const feature of terminal) {
    backlogFilesMoved += finishBacklogFile(root, feature, warnings)
    if (finishedIds.has(feature.id)) {
      // The history already owns this id. Dropping the active copy is the
      // only sane choice, but it must never happen silently.
      warnings.push(`duplicate id "${feature.id}" in ${FINISHED_ROADMAP_PATH}; the active copy was dropped instead of archived`)
      continue
    }
    finishedIds.add(feature.id)
    finishedFeatures.push(feature)
  }

  const nextActive: RoadmapFile = {
    ...active,
    features: (active.features ?? []).filter((feature) => !TERMINAL_STATUSES.has(String(feature.status))),
  }
  const nextFinished: RoadmapFile = {
    ...finished,
    versions: versions(active.versions, finished.versions),
    features: finishedFeatures,
  }

  try {
    // Finished FIRST: a crash between the two writes must leave the terminal
    // features in both files (the merge dedupes, the next archive cleans up),
    // never in neither.
    write(finishedPath, nextFinished)
    // Nothing moved: do not rewrite the active plan, only create/migrate the
    // archive. Rewriting it would reformat a file the human may be editing.
    if (terminal.length > 0) write(activePath, nextActive)
  } catch (error: any) {
    return { ...empty, warnings, error: `archiving failed: ${error?.message ?? error}` }
  }

  return { ok: true, moved: terminal.length, backlogFilesMoved, warnings }
}
