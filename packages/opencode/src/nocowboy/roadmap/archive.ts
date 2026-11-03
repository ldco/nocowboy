// Active vs finished roadmap.
//
// `docs/roadmap.json` is the plan the conductor works on. Once a feature is
// terminal (`done` or `abandoned`), keeping it in the active file makes the file
// grow without bound and every reader pay for history it never acts on. Terminal
// features move to `docs/roadmap-finished.json`; the active file keeps only what
// is still actionable.
//
// History is not lost: every reader (verify, docs generation, progress) merges
// both files, so a done feature is still verified and still appears in
// CHANGELOG.md. Archiving is a storage split, not a deletion.
//
// A finished feature may point at the backlog file it came from (`source`). When
// it is archived, that file moves from `docs/backlog/working/` to
// `docs/backlog/finished/` — the last step of the backlog lifecycle.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { TERMINAL_STATUSES } from "./status"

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

export interface RoadmapFeature {
  id: string
  title?: string
  status?: string
  /** Repo-relative backlog file this feature came from, when imported. */
  source?: string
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
    const finishedPath = path.join(root, FINISHED_ROADMAP_PATH)
    const finished = existsSync(finishedPath) ? read(finishedPath) : undefined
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
  /** Set when the terminal features were archived after the status write. */
  archived?: ArchiveResult
  warnings: string[]
  error?: string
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

  if (!TERMINAL_STATUSES.has(String(feature.status))) {
    feature.status = "done"
    try {
      write(activePath, active)
    } catch (error: any) {
      return { ok: false, warnings: [], error: `could not update ${ACTIVE_ROADMAP_PATH}: ${error?.message ?? error}` }
    }
  }

  const archived = archiveTerminalFeatures(root)
  return {
    ok: archived.ok,
    archived,
    warnings: archived.warnings,
    ...(archived.error ? { error: archived.error } : {}),
  }
}

/**
 * Move every terminal feature out of `docs/roadmap.json` into
 * `docs/roadmap-finished.json` (and its backlog file from `working/` to
 * `finished/`). Safe to run at any time; no-op when nothing is terminal.
 */
export function archiveTerminalFeatures(root: string): ArchiveResult {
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
  if (terminal.length === 0) return { ok: true, moved: 0, backlogFilesMoved: 0, warnings: [] }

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
    write(activePath, nextActive)
  } catch (error: any) {
    return { ...empty, warnings, error: `archiving failed: ${error?.message ?? error}` }
  }

  return { ok: true, moved: terminal.length, backlogFilesMoved, warnings }
}
