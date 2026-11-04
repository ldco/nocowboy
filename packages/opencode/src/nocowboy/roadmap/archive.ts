// Active vs finished roadmap.
//
// `docs/roadmap.json` is the plan the conductor works on. Once a feature is
// terminal (`done` or `abandoned`), keeping it in the active file makes the file
// grow without bound and every reader pay for history it never acts on. Terminal
// features move to `docs/roadmap_implemented.json`; the active file keeps only
// what is still actionable. Verification is scoped too: ordinary audits check
// the active plan, so the implemented archive is not re-tested on every commit
// (`--all` is the explicit full check).
//
// History is not lost: every reader (verify, docs generation, progress) merges
// both files, so a done feature is still verified and still appears in
// CHANGELOG.md. Archiving is a storage split, not a deletion.
//
// A finished feature may point at the backlog file it came from (`source`). When
// it is archived, that file moves from `docs/backlog/working/` to
// `docs/backlog/finished/` — the last step of the backlog lifecycle.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { REVIEW_STATUS, TERMINAL_STATUSES } from "./status"

export const ACTIVE_ROADMAP_PATH = "docs/roadmap.json"
export const IMPLEMENTED_ROADMAP_PATH = "docs/roadmap_implemented.json"
/** Pre-1.17 archive name. Read and migrated so history is never lost. */
export const LEGACY_FINISHED_ROADMAP_PATH = "docs/roadmap-finished.json"

/** Statuses that never need to stay in the active roadmap. */
export { TERMINAL_STATUSES } from "./status"

export interface RoadmapVersion {
  tag: string
  description?: string
  date?: string
  [key: string]: unknown
}

/**
 * The durable audit trail of one review cycle. `in_review` is a real state, not
 * a cosmetic badge: the item is verified by audit #2 in this state and only a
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
}

export interface FeatureReview {
  /** ISO timestamp of the latest move into `in_review`. */
  started_at: string
  /** ISO timestamp of the passing audit that completed the item. */
  completed_at?: string
  /** ISO timestamp of the latest failing audit. */
  failed_at?: string
  /** Number of review cycles this item has been through. */
  attempts?: number
  /** The latest audit result. */
  audit?: ReviewAudit
}

export interface RoadmapFeature {
  id: string
  title?: string
  status?: string
  /** Repo-relative backlog file this feature came from, when imported. */
  source?: string
  /** Review/audit trail for the `in_review` lifecycle. */
  review?: FeatureReview
  [key: string]: unknown
}

export interface RoadmapFile {
  versions?: RoadmapVersion[]
  features?: RoadmapFeature[]
  [key: string]: unknown
}

function read(file: string): RoadmapFile {
  return JSON.parse(readFileSync(file, "utf-8")) as RoadmapFile
}

/** Write via a temp file so a crash cannot leave half a roadmap behind. */
function write(file: string, data: RoadmapFile): void {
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
    const active = read(activePath)
    // New archive first, then the legacy name (a half-finished migration must
    // not drop history). `mergeRoadmaps` dedupes by id.
    let finished: RoadmapFile | undefined
    for (const name of [IMPLEMENTED_ROADMAP_PATH, LEGACY_FINISHED_ROADMAP_PATH]) {
      const file = path.join(root, name)
      if (!existsSync(file)) continue
      const next = read(file)
      finished = finished ? mergeRoadmaps(finished, next) : next
    }
    return { active, ...(finished ? { finished } : {}) }
  } catch (error: any) {
    return { error: error?.message ?? String(error) }
  }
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

export interface MarkDoneResult {
  ok: boolean
  /**
   * The item was moved to `in_review` instead of `done`: no passing audit has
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
  ok: boolean
  /** Ids promoted to `done` because the audit passed. */
  promoted: string[]
  /** Ids sent back to `in_progress` because the audit failed. */
  returned: string[]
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

function noteLine(audit: ReviewAudit): string {
  const first = audit.error?.trim().split("\n").filter(Boolean).at(-1)
  return `Audit #2 FAILED at ${audit.at}${first ? `: ${first.slice(0, 300)}` : ""}`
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

export interface NormalizeReviewResult {
  ok: boolean
  /** Active `done` items that had no passing audit and were moved to review. */
  corrected: string[]
  warnings: string[]
  error?: string
}

/**
 * Refuse to let a hand-edited `done` skip the review lifecycle.
 *
 * An agent (or a human) can edit docs/roadmap.json directly. Before the audit
 * verifies anything, every active `done` without a passing review is moved to
 * `in_review`: its verify directives then run in this audit, PASS promotes it
 * legitimately, and FAIL returns it to `in_progress`. Finished history is not
 * touched — it was completed before the review trail existed.
 */
export function normalizeUnreviewedDone(root: string, at = new Date().toISOString()): NormalizeReviewResult {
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
    feature.status = REVIEW_STATUS
    feature.review = {
      ...(previous?.failed_at ? { failed_at: previous.failed_at } : {}),
      attempts: (previous?.attempts ?? 0) + 1,
      started_at: at,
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
    warnings: corrected.map((id) => `"${id}" was done without a passing audit; moved to in_review`),
  }
}

/**
 * Apply the result of audit #2 to every item currently in review.
 *
 * PASS  — the item's verify directives ran in the merged trunk, so it becomes
 *         `done`, gets the audit record, and is archived.
 * FAIL  — the item is NOT complete: it goes back to `in_progress` with the
 *         failure in its trail and notes, so the conductor resumes it.
 */
export function settleReviews(root: string, audit: ReviewAudit): SettleReviewsResult {
  const empty: SettleReviewsResult = { ok: false, promoted: [], returned: [], warnings: [] }
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { ...empty, error: `${ACTIVE_ROADMAP_PATH} not found` }

  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ...empty, error: `${ACTIVE_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}` }
  }

  const reviewed = (active.features ?? []).filter((feature) => feature?.status === REVIEW_STATUS)
  if (reviewed.length === 0) return { ok: true, promoted: [], returned: [], warnings: [] }

  const promoted: string[] = []
  const returned: string[] = []
  for (const feature of reviewed) {
    const previous = reviewOf(feature)
    const review: FeatureReview = {
      ...(previous ?? { started_at: audit.at }),
      audit,
    }
    if (audit.ok) {
      feature.status = "done"
      review.completed_at = audit.at
      promoted.push(feature.id)
    } else {
      feature.status = "in_progress"
      review.failed_at = audit.at
      returned.push(feature.id)
      appendFailNote(feature, audit)
    }
    feature.review = review
  }

  try {
    write(activePath, active)
  } catch (error: any) {
    return { ...empty, error: `could not update ${ACTIVE_ROADMAP_PATH}: ${error?.message ?? error}` }
  }

  const warnings: string[] = []
  const archived = audit.ok ? archiveTerminalFeatures(root) : undefined
  if (archived && !archived.ok) warnings.push(`roadmap archive failed: ${archived.error ?? "unknown error"}`)
  if (archived) warnings.push(...archived.warnings)
  return {
    ok: true,
    promoted,
    returned,
    ...(archived ? { archived } : {}),
    warnings,
  }
}

/**
 * Mark one feature `done` and archive it through the same path a finished
 * worktree uses: write the terminal status to `docs/roadmap.json`, then call
 * `archiveTerminalFeatures`, which moves it to `docs/roadmap_implemented.json` and
 * finishes its backlog file. This is the action behind the sidebar's explicit
 * "mark done" — it must never be a local signal that only hides the row.
 *
 * An already-terminal active feature is archived as-is; the duplicate-id case
 * is handled by `archiveTerminalFeatures` (drop the active copy with a warning).
 */
export function markFeatureDone(root: string, id: string): MarkDoneResult {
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
    // audit covering this item, "done" would be a false positive, so the write
    // is downgraded to `in_review` and the item stays in the plan.
    if (!reviewPassed(feature)) {
      const wasReview = feature.status === REVIEW_STATUS
      const previous = reviewOf(feature)
      feature.status = REVIEW_STATUS
      feature.review = {
        ...(previous?.failed_at ? { failed_at: previous.failed_at } : {}),
        attempts: (previous?.attempts ?? 0) + (wasReview ? 0 : 1),
        started_at: wasReview && previous ? previous.started_at : new Date().toISOString(),
      }
      deferred = true
    } else {
      feature.status = "done"
    }
    try {
      write(activePath, active)
    } catch (error: any) {
      return { ok: false, warnings: [], error: `could not update ${ACTIVE_ROADMAP_PATH}: ${error?.message ?? error}` }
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
 * `docs/roadmap_implemented.json` (and its backlog file from `working/` to
 * `finished/`). Safe to run at any time; a no-op when nothing is terminal.
 *
 * `create` makes the archive file exist even when the active plan has no
 * terminal feature yet. The roadmap run calls it on start, so every project
 * gets the two-file layout on the first "finish roadmap" instead of keeping
 * finished work in the active file forever.
 */
export function archiveTerminalFeatures(root: string, options: { create?: boolean } = {}): ArchiveResult {
  const empty: ArchiveResult = { ok: false, moved: 0, backlogFilesMoved: 0, warnings: [] }
  const activePath = path.join(root, ACTIVE_ROADMAP_PATH)
  if (!existsSync(activePath)) return { ...empty, error: `${ACTIVE_ROADMAP_PATH} not found` }

  let active: RoadmapFile
  try {
    active = read(activePath)
  } catch (error: any) {
    return { ...empty, error: `${ACTIVE_ROADMAP_PATH} is not valid JSON: ${error?.message ?? error}` }
  }

  const finishedPath = path.join(root, IMPLEMENTED_ROADMAP_PATH)
  const legacyPath = path.join(root, LEGACY_FINISHED_ROADMAP_PATH)
  let finished: RoadmapFile = { versions: [], features: [] }
  for (const file of [finishedPath, legacyPath]) {
    if (!existsSync(file)) continue
    try {
      finished = mergeRoadmaps(finished, read(file))
    } catch (error: any) {
      return { ...empty, error: `${path.relative(root, file)} is not valid JSON: ${error?.message ?? error}` }
    }
  }

  const terminal = (active.features ?? []).filter((feature) => TERMINAL_STATUSES.has(String(feature.status)))
  const create = options.create === true && !existsSync(finishedPath)
  // A legacy archive with nothing new to move still needs the migration below:
  // otherwise the old file survives forever and two archives can drift.
  if (terminal.length === 0 && !existsSync(legacyPath) && !create) {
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
      warnings.push(`duplicate id "${feature.id}" in ${IMPLEMENTED_ROADMAP_PATH}; the active copy was dropped instead of archived`)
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
    // The new archive now owns the history; drop the legacy file so two files
    // cannot drift. Only after both writes succeeded.
    if (existsSync(legacyPath)) {
      try {
        rmSync(legacyPath, { force: true })
        warnings.push(`migrated ${LEGACY_FINISHED_ROADMAP_PATH} to ${IMPLEMENTED_ROADMAP_PATH}`)
      } catch (error: any) {
        warnings.push(`could not remove ${LEGACY_FINISHED_ROADMAP_PATH}: ${error?.message ?? error}`)
      }
    }
  } catch (error: any) {
    return { ...empty, warnings, error: `archiving failed: ${error?.message ?? error}` }
  }

  return { ok: true, moved: terminal.length, backlogFilesMoved, warnings }
}
