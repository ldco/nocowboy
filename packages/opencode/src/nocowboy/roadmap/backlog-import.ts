// Backlog → roadmap, and the backlog's own lifecycle.
//
// One input surface: `docs/backlog/`. Each markdown file is one idea.
//
//   docs/backlog/<name>.md          waiting to be planned
//   docs/backlog/working/<name>.md  imported into roadmap.json, not done yet
//   docs/backlog/finished/<name>.md its feature reached done/abandoned
//
// The order is fixed and one-way:
//   1. read the inbox and append new features to `docs/roadmap.json`;
//   2. ONLY after the roadmap was written, move the imported files to `working/`;
//   3. when the feature becomes terminal, `archiveTerminalFeatures` moves the
//      file from `working/` to `finished/`.
//
// Nothing here edits a backlog file's contents, and a failed write never moves
// a file: the roadmap is the source of truth for "was this imported?".
//
// `docs/BACKLOG.md` and the old `docs/human_backlog/` folders are no longer read.
// They are reported as legacy so a project can migrate, never deleted.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import path from "node:path"
import { BACKLOG_SCOPE_ALL, RELEASE_FOLDER, type BacklogImportScope } from "./backlog-scope"
import { deriveVerify, hasRunnableVerify, type VerifyDef } from "./verify"

export const BACKLOG_DIR = "docs/backlog"
export const BACKLOG_WORKING = "docs/backlog/working"
const FINISHED_ROADMAP_PATH = "docs/roadmap-finished.json"

/** Archive folders inside the backlog. Every other folder is a release. */
export const BACKLOG_ARCHIVE_DIRS = ["working", "finished"] as const

const VERSION = RELEASE_FOLDER
const PACKAGE_JSON = path.join("packages", "opencode", "package.json")

/** Paths that used to be inputs. Reported, never read, never deleted. */
export const LEGACY_BACKLOG_PATHS = ["docs/BACKLOG.md", "docs/human_backlog", "docs/human-backlog"]

const H1 = /^#\s+(.+)$/m

export interface BacklogEntry {
  /** Stable slug from the filename, made unique at merge time. */
  id: string
  title: string
  /** Roadmap version tag this idea belongs to (`v1.8.6`). */
  version?: string
  notes?: string
  /** Runnable proof derived from the ticket body (ADR-025); empty = unverifiable. */
  verify?: VerifyDef[]
  /** Repo-relative inbox path the file had before the import. */
  originalSource: string
  /** Repo-relative path the file will have in `working/` after the import. */
  source: string
}

export interface RoadmapFeature {
  id: string
  title: string
  status: string
  version?: string
  notes?: string
  source?: string
  verify?: VerifyDef[]
  [key: string]: unknown
}

export interface RoadmapData {
  versions?: Array<{ tag: string; description?: string }>
  features?: RoadmapFeature[]
  [key: string]: unknown
}

interface ImportResult {
  ok: boolean
  added: number
  skipped: number
  /** Files moved from the inbox to `docs/backlog/working/`. */
  moved: number
  /** Inbox paths that were read (including skipped duplicates). */
  sources: string[]
  /** Only the inbox paths that were actually moved into `working/`. */
  movedSources: string[]
  features: string[]
  /** Imported feature ids whose ticket carried no runnable verify directive. */
  unverifiable: string[]
  /** Imported ideas per release tag, in first-seen order. */
  releases: Array<{ tag: string; count: number }>
  warnings: string[]
  message: string
}

/** URL-safe-ish slug; keeps unicode letters (Russian titles are common). */
export function slugifyTitle(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "")
}

function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
}

/** `1.8.6` and `v1.8.6` both become the roadmap tag `v1.8.6`. */
export function versionTag(name: string): string | undefined {
  const trimmed = name.trim()
  if (!VERSION.test(trimmed)) return undefined
  return `v${trimmed.replace(/^v/i, "")}`
}

/** Directory name used for a tag: the tag without its `v` prefix. */
export function releaseDirName(tag: string): string {
  return tag.replace(/^v/i, "")
}

function parseVersion(tag: string): [number, number, number] | undefined {
  const match = VERSION.exec(tag.trim())
  if (!match) return undefined
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/** Semver order with the same prerelease rule npm uses: 1.0.0-rc < 1.0.0. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return a.localeCompare(b)
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] - right[i]
  }
  const leftPre = VERSION.exec(a.trim())?.[4]
  const rightPre = VERSION.exec(b.trim())?.[4]
  if (leftPre === rightPre) return 0
  if (!leftPre) return 1
  if (!rightPre) return -1
  return leftPre.localeCompare(rightPre)
}

/** Current release, read from the package the binary is built from. */
function currentVersion(root: string): string | undefined {
  const file = path.join(root, PACKAGE_JSON)
  if (!existsSync(file)) return undefined
  try {
    const version = (JSON.parse(readFileSync(file, "utf-8")) as { version?: unknown }).version
    return typeof version === "string" && VERSION.test(version) ? version : undefined
  } catch {
    // A malformed package.json means "no current version" — the import simply
    // leaves root ideas unscheduled instead of guessing a release.
    return undefined
  }
}

function bumpPatch(version: string): string | undefined {
  const parsed = parseVersion(version)
  if (!parsed) return undefined
  return `${parsed[0]}.${parsed[1]}.${parsed[2] + 1}`
}

/**
 * The release that ideas in the inbox root belong to: the earliest release
 * folder newer than the current package version, or a patch bump of it when no
 * newer folder exists. It never invents a minor or major release.
 */
export function nextReleaseVersion(root: string, releaseTags: string[]): string | undefined {
  const current = currentVersion(root)
  const future = releaseTags
    .filter((tag) => (current ? compareVersions(tag, `v${current}`) > 0 : true))
    .sort(compareVersions)
  if (future.length > 0) return future[0]
  if (!current) return undefined
  const bumped = bumpPatch(current)
  return bumped ? `v${bumped}` : undefined
}

/** One markdown file = one idea; the first `# Heading` names it. */
export function parseBacklogFile(input: {
  name: string
  text: string
  source: string
  /** Release tag the file's folder schedules it for. */
  version?: string
}): BacklogEntry | undefined {
  const stem = input.name.replace(/\.md$/i, "")
  if (!stem || /^readme$/i.test(stem)) return undefined
  const h1 = H1.exec(input.text)
  const title = (h1?.[1] ?? stem.replace(/[-_]+/g, " ")).trim().replace(/\s+/g, " ")
  if (!title) return undefined
  // The whole body is kept. A capped copy silently dropped the "## AC" and
  // "## Точки кода" sections from every long idea, so a planner reading the
  // roadmap saw a truncated plan with no way to notice. The source file stays
  // in `working/`, but the roadmap entry must be complete on its own.
  const notes = h1 ? input.text.replace(H1, "").trim() : input.text.trim()
  // The ticket's own proof (ADR-025). A ticket without a runnable verification
  // line imports unverifiable instead of the harness guessing a command.
  const verify = deriveVerify(input.text)
  const id = slugifyTitle(stem) || slugifyTitle(title)
  if (!id) return undefined
  const releaseDir = input.version ? `${releaseDirName(input.version)}/` : ""
  return {
    id,
    title,
    ...(input.version ? { version: input.version } : {}),
    ...(notes ? { notes } : {}),
    ...(verify.length > 0 ? { verify } : {}),
    originalSource: input.source,
    // readInbox overrides this with a collision-free name; the slug is the
    // right default for a direct parse.
    source: `${BACKLOG_WORKING}/${releaseDir}${id}.md`,
  }
}

export interface MergeResult {
  data: RoadmapData
  added: RoadmapFeature[]
  skipped: number
}

/**
 * Append entries as `planned` features. Dedupe is by title (case/punctuation
 * insensitive) across the active roadmap AND its finished history — otherwise a
 * ticket that was already completed and archived would be imported again, and
 * the same idea would exist in `working/` and `finished/` at once. Ids are
 * namespaced on collision.
 *
 * An idea's release comes from where the human put the file: a release folder
 * (`docs/backlog/1.8.6/`) schedules its ideas for `v1.8.6`; a root file is
 * scheduled for the next release (see `nextReleaseVersion`). A release that is
 * not in `versions` yet is registered by tag only, with NO description:
 * release prose is the human's, and a tool-written placeholder such as
 * "Imported from the backlog" ends up in ROADMAP.md and CHANGELOG.md as if it
 * were the release name. Generated docs render the bare tag until the human
 * writes the prose.
 */
export function mergeBacklogEntries(
  data: RoadmapData,
  entries: BacklogEntry[],
  archived?: RoadmapData,
): MergeResult {
  const features = [...(data.features ?? [])]
  const releases = [...(data.versions ?? [])]
  const knownReleases = new Set(releases.map((release) => release.tag))
  const ids = new Set(features.map((feature) => feature.id))
  const titles = new Set(features.map((feature) => normalizeTitle(feature.title)))
  for (const feature of archived?.features ?? []) {
    if (typeof feature.title === "string") titles.add(normalizeTitle(feature.title))
  }
  const added: RoadmapFeature[] = []
  let skipped = 0

  for (const item of entries) {
    const key = normalizeTitle(item.title)
    if (!key || !item.id || titles.has(key)) {
      skipped++
      continue
    }
    let id = item.id
    let n = 2
    while (ids.has(id)) id = `${item.id}-${n++}`
    const notes = item.notes ? `${item.notes}\n\nSource: ${item.source}` : `Source: ${item.source}`
    if (item.version && !knownReleases.has(item.version)) {
      releases.push({ tag: item.version })
      knownReleases.add(item.version)
    }
    const feature: RoadmapFeature = {
      id,
      title: item.title,
      status: "planned",
      ...(item.version ? { version: item.version } : {}),
      notes,
      source: item.source,
      ...(item.verify && item.verify.length > 0 ? { verify: item.verify } : {}),
    }
    features.push(feature)
    ids.add(id)
    titles.add(key)
    added.push(feature)
  }

  const next: RoadmapData = { ...data, features }
  if (data.versions !== undefined || releases.length > 0) next.versions = releases
  return { data: next, added, skipped }
}

/**
 * Remove a release folder that the import emptied. A move must not leave an
 * empty `docs/backlog/1.12.0/` behind: it looks like the ideas are still there
 * while every file now lives in `working/`. The inbox root and the archives are
 * never removed.
 */
function pruneEmptyReleaseDir(dir: string, root: string): void {
  if (path.resolve(dir) === path.resolve(path.join(root, BACKLOG_DIR))) return
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir)
  } catch {
    // A missing or non-empty folder is fine: only the emptied release is ours.
  }
}

function uniqueTarget(dir: string, name: string, reserved?: Set<string>): string {
  const ext = path.extname(name)
  const stem = name.slice(0, name.length - ext.length)
  let candidate = path.join(dir, name)
  let n = 2
  while (existsSync(candidate) || reserved?.has(candidate)) candidate = path.join(dir, `${stem}-${n++}${ext}`)
  return candidate
}

interface InboxFile {
  name: string
  rel: string
  /** Release tag inherited from the folder the file sits in. */
  version?: string
}

export function isIdeaFile(name: string): boolean {
  return /\.md$/i.test(name) && !/^readme\.md$/i.test(name)
}

export function isBacklogArchiveDir(name: string): boolean {
  return (BACKLOG_ARCHIVE_DIRS as ReadonlyArray<string>).includes(name)
}

/**
 * Inbox files: markdown in the backlog root, plus markdown one level down in
 * release folders (`docs/backlog/1.8.6/`). `working/` and `finished/` are
 * archives. A folder that is not a version is somebody's scratch space — its
 * files are skipped and reported, never silently attributed to a release.
 *
 * `scope` narrows the read to the unit the human picked in the import dialog.
 */
function inboxFiles(root: string, scope: BacklogImportScope): { files: InboxFile[]; skippedDirs: string[] } {
  const dir = path.join(root, BACKLOG_DIR)
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return { files: [], skippedDirs: [] }
  const files: InboxFile[] = []
  const skippedDirs: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile()) {
      if (scope.kind !== "dir" && isIdeaFile(entry.name)) files.push({ name: entry.name, rel: `${BACKLOG_DIR}/${entry.name}` })
      continue
    }
    if (!entry.isDirectory() || isBacklogArchiveDir(entry.name)) continue
    if (scope.kind === "files") continue
    if (scope.kind === "dir" && entry.name !== scope.name) continue
    const version = versionTag(entry.name)
    if (!version) {
      skippedDirs.push(`${BACKLOG_DIR}/${entry.name}`)
      continue
    }
    const groupDir = path.join(dir, entry.name)
    for (const inner of readdirSync(groupDir, { withFileTypes: true })) {
      if (!inner.isFile() || !isIdeaFile(inner.name)) continue
      files.push({ name: inner.name, rel: `${BACKLOG_DIR}/${entry.name}/${inner.name}`, version })
    }
  }
  return { files: files.sort((a, b) => a.rel.localeCompare(b.rel)), skippedDirs: skippedDirs.sort() }
}

function legacyWarnings(root: string): string[] {
  const warnings: string[] = []
  for (const legacy of LEGACY_BACKLOG_PATHS) {
    if (!existsSync(path.join(root, legacy))) continue
    warnings.push(
      `${legacy} is no longer read. Move its ideas into ${BACKLOG_DIR}/<name>.md (one file per idea); the legacy path was not deleted.`,
    )
  }
  return warnings
}

/**
 * Read the inbox and compute the `working/` destination of every entry. The
 * release folder is mirrored into `working/` (`working/1.8.6/<id>.md`) so the
 * grouping survives the import and lands in `finished/` unchanged.
 */
function readInbox(root: string, scope: BacklogImportScope): {
  entries: BacklogEntry[]
  sources: string[]
  releases: string[]
  skippedDirs: string[]
} {
  const entries: BacklogEntry[] = []
  const sources: string[] = []
  const reserved = new Set<string>()
  const { files, skippedDirs } = inboxFiles(root, scope)
  const releases = [...new Set(files.flatMap((file) => (file.version ? [file.version] : [])))]
  const fallback = nextReleaseVersion(root, releases)
  const workingRoot = path.join(root, BACKLOG_WORKING)
  for (const file of files) {
    const text = readFileSync(path.join(root, file.rel), "utf-8")
    const version = file.version ?? fallback
    const entry = parseBacklogFile({ name: file.name, text, source: file.rel, ...(version ? { version } : {}) })
    if (!entry) continue
    const releaseDir = entry.version ? releaseDirName(entry.version) : ""
    const target = uniqueTarget(releaseDir ? path.join(workingRoot, releaseDir) : workingRoot, `${entry.id}.md`, reserved)
    reserved.add(target)
    entry.source = `${BACKLOG_WORKING}/${releaseDir ? `${releaseDir}/` : ""}${path.posix.basename(target)}`
    entries.push(entry)
    sources.push(file.rel)
  }
  return { entries, sources, releases, skippedDirs }
}

export function formatImportResult(result: ImportResult): string {
  if (!result.ok) return `Backlog import failed: ${result.message}`

  const lines: string[] = []
  if (result.sources.length === 0) {
    lines.push(`Backlog import: ${BACKLOG_DIR}/ has no .md files — nothing to read.`)
  } else if (result.added === 0) {
    lines.push(
      result.skipped > 0
        ? `Backlog import: nothing new — all ${result.skipped} item(s) are already planned or finished.`
        : `Backlog import: nothing to import — ${result.sources.join(", ")} has no items.`,
    )
  } else {
    lines.push(
      `Backlog import: added ${result.added} feature(s) to docs/roadmap.json and moved ${result.moved} file(s) to ${BACKLOG_WORKING}/.`,
    )
    lines.push("")
    for (const title of result.features) lines.push(`  + ${title}`)
    if (result.releases.length > 0) {
      lines.push("", `  releases: ${result.releases.map((release) => `${release.tag} (${release.count})`).join(", ")}`)
    }
    if (result.skipped > 0) lines.push("", `  skipped ${result.skipped} already present (left in ${BACKLOG_DIR}/)`)
    if (result.unverifiable.length > 0) {
      lines.push("")
      lines.push(`  ⚠️  ${result.unverifiable.length} imported without a runnable verify directive: ${result.unverifiable.join(", ")}`)
      lines.push("      Author the proof in the backlog ticket, then run `nocowboy roadmap backfill-verify`.")
    }
    lines.push("", `Sources: ${result.sources.join(", ")}. Contents were not edited.`)
  }
  for (const warning of result.warnings) lines.push("", `⚠️  ${warning}`)
  return lines.join("\n")
}

/**
 * Commit what the import changed (roadmap.json, the moved inbox files, and the
 * regenerated docs if they exist). The harness owns these transitions — the
 * same way `worktree finish` commits roadmap metadata — and an uncommitted
 * `working/` file would otherwise block the next stage's finish as dirty trunk
 * changes. Outside git, or with nothing staged, this is a silent no-op.
 */
export function commitBacklogImport(root: string, sources: string[] = []): { committed: boolean; error?: string } {
  const inGit = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { killSignal: "SIGKILL", timeout: 60_000, cwd: root, encoding: "utf-8" })
  if (inGit.status !== 0) return { committed: false }

  // Only the harness's own paths. The inbox itself is never staged wholesale:
  // a human's uncommitted idea file must not be swept into a harness commit.
  const paths = [
    "docs/roadmap.json",
    "docs/backlog/working",
    "docs/backlog/finished",
    "docs/ROADMAP.md",
    "docs/CHANGELOG.md",
  ].filter((rel) => existsSync(path.join(root, rel)))
  spawnSync("git", ["add", "-A", "--", ...paths], { killSignal: "SIGKILL", timeout: 60_000, cwd: root, encoding: "utf-8" })
  // Best effort: an imported file that was tracked in git leaves a deletion at
  // its inbox path; untracked files simply fail this and have nothing to stage.
  for (const source of sources) spawnSync("git", ["add", "-A", "--", source], { killSignal: "SIGKILL", timeout: 60_000, cwd: root, encoding: "utf-8" })

  const staged = spawnSync("git", ["diff", "--cached", "--quiet"], { killSignal: "SIGKILL", timeout: 60_000, cwd: root })
  if (staged.status === 0) return { committed: false }

  const commit = spawnSync("git", ["commit", "--no-verify", "-m", "docs(roadmap): import backlog items"], { killSignal: "SIGKILL", timeout: 60_000,
    cwd: root,
    encoding: "utf-8",
  })
  if (commit.status !== 0) return { committed: false, error: (commit.stderr || commit.stdout).trim() }
  return { committed: true }
}

/**
 * Regenerate ROADMAP.md/CHANGELOG.md after an import, using the project's own
 * generator when it ships one. Returns `skipped: true` for projects without
 * `scripts/generate-docs.ts`.
 */
export function regenerateRoadmapDocs(root: string): { ok: boolean; skipped: boolean; error?: string } {
  const script = path.join(root, "scripts", "generate-docs.ts")
  if (!existsSync(script)) return { ok: true, skipped: true }
  const result = spawnSync("bun", ["run", script], { killSignal: "SIGKILL", cwd: root, encoding: "utf-8", timeout: 60_000 })
  if (result.status === 0) return { ok: true, skipped: false }
  return {
    ok: false,
    skipped: false,
    error: (result.stderr || result.stdout || `exit code ${result.status}`).trim(),
  }
}

/**
 * Import everything from `docs/backlog/*.md` into `docs/roadmap.json`, then move
 * the imported files to `docs/backlog/working/`. Returns `ok: false` (never
 * throws) when the roadmap is missing/unreadable.
 */
export function importBacklog(root: string, scope: BacklogImportScope = BACKLOG_SCOPE_ALL): ImportResult {
  const empty: ImportResult = {
    ok: false,
    added: 0,
    skipped: 0,
    moved: 0,
    sources: [],
    movedSources: [],
    features: [],
    unverifiable: [],
    releases: [],
    warnings: [],
    message: "",
  }
  const dataPath = path.join(root, "docs", "roadmap.json")
  if (!existsSync(dataPath)) {
    return { ...empty, message: `docs/roadmap.json not found at ${dataPath}. Run \`nocowboy roadmap init\` first.` }
  }

  let data: RoadmapData
  try {
    data = JSON.parse(readFileSync(dataPath, "utf-8")) as RoadmapData
  } catch (error: any) {
    return { ...empty, message: `docs/roadmap.json is not valid JSON: ${error?.message ?? error}` }
  }
  if (!Array.isArray(data.features)) {
    return { ...empty, message: "docs/roadmap.json has no features array." }
  }

  const warnings = legacyWarnings(root)
  const { entries, sources, skippedDirs } = readInbox(root, scope)
  for (const dir of skippedDirs) {
    warnings.push(`${dir}/ is not a release folder (expected ${BACKLOG_DIR}/<x.y.z>/); its files were skipped.`)
  }

  // The finished history is part of the dedupe set: a done ticket must not be
  // planned again just because the active roadmap no longer contains it.
  let archived: RoadmapData | undefined
  const finishedPath = path.join(root, FINISHED_ROADMAP_PATH)
  if (existsSync(finishedPath)) {
    try {
      archived = JSON.parse(readFileSync(finishedPath, "utf-8")) as RoadmapData
    } catch (error: any) {
      warnings.push(`${FINISHED_ROADMAP_PATH} is not valid JSON; duplicate titles there are not detected: ${error?.message ?? error}`)
    }
  }

  const merged = mergeBacklogEntries(data, entries, archived)

  // 1. The roadmap is written BEFORE any file moves. If this throws, the inbox
  //    is untouched and the next click retries the same batch.
  if (merged.added.length > 0) {
    writeFileSync(dataPath, JSON.stringify(merged.data, null, 2) + "\n", "utf-8")
  }

  // 2. Only then move the imported files. A move failure corrects the feature's
  //    `source` back to the inbox path instead of leaving a dangling pointer.
  let moved = 0
  let corrected = false
  const movedSources: string[] = []
  for (const entry of entries) {
    const feature = merged.added.find((item) => item.source === entry.source)
    if (!feature) continue
    const from = path.join(root, entry.originalSource)
    const to = path.join(root, entry.source)
    try {
      mkdirSync(path.dirname(to), { recursive: true })
      // `renameSync` is the move. A copy would leave the idea in the inbox,
      // working/ and finished/ at the same time — exactly the mess the lifecycle
      // must never create.
      renameSync(from, to)
      pruneEmptyReleaseDir(path.dirname(from), root)
      movedSources.push(entry.originalSource)
      moved++
    } catch (error: any) {
      feature.source = entry.originalSource
      corrected = true
      warnings.push(`could not move ${entry.originalSource} to ${entry.source}: ${error?.message ?? error}`)
    }
  }
  if (corrected) writeFileSync(dataPath, JSON.stringify(merged.data, null, 2) + "\n", "utf-8")

  const counts = new Map<string, number>()
  for (const feature of merged.added) {
    const tag = typeof feature.version === "string" ? feature.version : undefined
    if (tag) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  }

  return {
    ok: true,
    added: merged.added.length,
    skipped: merged.skipped,
    moved,
    sources,
    movedSources,
    features: merged.added.map((feature) => feature.title),
    unverifiable: merged.added.filter((feature) => !hasRunnableVerify(feature)).map((feature) => feature.id),
    releases: [...counts].map(([tag, count]) => ({ tag, count })),
    warnings,
    message: "ok",
  }
}
