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

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import path from "node:path"

export const BACKLOG_DIR = "docs/backlog"
export const BACKLOG_WORKING = "docs/backlog/working"
export const BACKLOG_FINISHED = "docs/backlog/finished"
export const BACKLOG_README = "README.md"

/** Paths that used to be inputs. Reported, never read, never deleted. */
export const LEGACY_BACKLOG_PATHS = ["docs/BACKLOG.md", "docs/human_backlog", "docs/human-backlog"]

const H1 = /^#\s+(.+)$/m

export interface BacklogEntry {
  /** Stable slug from the filename, made unique at merge time. */
  id: string
  title: string
  notes?: string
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
  [key: string]: unknown
}

export interface RoadmapData {
  versions?: Array<{ tag: string; description?: string }>
  features?: RoadmapFeature[]
  [key: string]: unknown
}

export interface ImportResult {
  ok: boolean
  added: number
  skipped: number
  /** Files moved from the inbox to `docs/backlog/working/`. */
  moved: number
  sources: string[]
  features: string[]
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

/** One markdown file = one idea; the first `# Heading` names it. */
export function parseBacklogFile(input: { name: string; text: string; source: string }): BacklogEntry | undefined {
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
  const id = slugifyTitle(stem) || slugifyTitle(title)
  if (!id) return undefined
  return {
    id,
    title,
    ...(notes ? { notes } : {}),
    originalSource: input.source,
    // readInbox overrides this with a collision-free name; the slug is the
    // right default for a direct parse.
    source: `${BACKLOG_WORKING}/${id}.md`,
  }
}

export interface MergeResult {
  data: RoadmapData
  added: RoadmapFeature[]
  skipped: number
}

/**
 * Append entries as `planned` features. Dedupe is by title (case/punctuation
 * insensitive); ids are namespaced on collision. Imported items get NO version:
 * importing ideas must not silently attribute them to a release. The roadmap
 * renders versionless planned features under "Unscheduled".
 */
export function mergeBacklogEntries(data: RoadmapData, entries: BacklogEntry[]): MergeResult {
  const features = [...(data.features ?? [])]
  const ids = new Set(features.map((feature) => feature.id))
  const titles = new Set(features.map((feature) => normalizeTitle(feature.title)))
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
    const feature: RoadmapFeature = {
      id,
      title: item.title,
      status: "planned",
      notes,
      source: item.source,
    }
    features.push(feature)
    ids.add(id)
    titles.add(key)
    added.push(feature)
  }

  return { data: { ...data, features }, added, skipped }
}

function uniqueTarget(dir: string, name: string, reserved?: Set<string>): string {
  const ext = path.extname(name)
  const stem = name.slice(0, name.length - ext.length)
  let candidate = path.join(dir, name)
  let n = 2
  while (existsSync(candidate) || reserved?.has(candidate)) candidate = path.join(dir, `${stem}-${n++}${ext}`)
  return candidate
}

/** Top-level markdown files only: `working/` and `finished/` are archives. */
function inboxFiles(root: string): Array<{ name: string; rel: string }> {
  const dir = path.join(root, BACKLOG_DIR)
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name) && !/^readme\.md$/i.test(entry.name))
    .map((entry) => ({ name: entry.name, rel: `${BACKLOG_DIR}/${entry.name}` }))
    .sort((a, b) => a.name.localeCompare(b.name))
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

/** Read the inbox and compute the `working/` destination of every entry. */
function readInbox(root: string): { entries: BacklogEntry[]; sources: string[] } {
  const entries: BacklogEntry[] = []
  const sources: string[] = []
  const targetDir = path.join(root, BACKLOG_WORKING)
  const reserved = new Set<string>()
  for (const file of inboxFiles(root)) {
    const text = readFileSync(path.join(root, file.rel), "utf-8")
    const entry = parseBacklogFile({ name: file.name, text, source: file.rel })
    if (!entry) continue
    const target = uniqueTarget(targetDir, `${entry.id}.md`, reserved)
    reserved.add(target)
    entry.source = `${BACKLOG_WORKING}/${path.basename(target)}`
    entries.push(entry)
    sources.push(file.rel)
  }
  return { entries, sources }
}

export function formatImportResult(result: ImportResult): string {
  if (!result.ok) return `Backlog import failed: ${result.message}`

  const lines: string[] = []
  if (result.sources.length === 0) {
    lines.push(`Backlog import: ${BACKLOG_DIR}/ has no .md files — nothing to read.`)
  } else if (result.added === 0) {
    lines.push(
      result.skipped > 0
        ? `Backlog import: nothing new — all ${result.skipped} item(s) are already in docs/roadmap.json.`
        : `Backlog import: nothing to import — ${result.sources.join(", ")} has no items.`,
    )
  } else {
    lines.push(
      `Backlog import: added ${result.added} feature(s) to docs/roadmap.json and moved ${result.moved} file(s) to ${BACKLOG_WORKING}/.`,
    )
    lines.push("")
    for (const title of result.features) lines.push(`  + ${title}`)
    if (result.skipped > 0) lines.push("", `  skipped ${result.skipped} already present (left in ${BACKLOG_DIR}/)`)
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
  const inGit = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: root, encoding: "utf-8" })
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
  spawnSync("git", ["add", "-A", "--", ...paths], { cwd: root, encoding: "utf-8" })
  // Best effort: an imported file that was tracked in git leaves a deletion at
  // its inbox path; untracked files simply fail this and have nothing to stage.
  for (const source of sources) spawnSync("git", ["add", "-A", "--", source], { cwd: root, encoding: "utf-8" })

  const staged = spawnSync("git", ["diff", "--cached", "--quiet"], { cwd: root })
  if (staged.status === 0) return { committed: false }

  const commit = spawnSync("git", ["commit", "--no-verify", "-m", "docs(roadmap): import backlog items"], {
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
  const result = spawnSync("bun", ["run", script], { cwd: root, encoding: "utf-8", timeout: 60_000 })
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
export function importBacklog(root: string): ImportResult {
  const empty: ImportResult = {
    ok: false,
    added: 0,
    skipped: 0,
    moved: 0,
    sources: [],
    features: [],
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
  const { entries, sources } = readInbox(root)
  const merged = mergeBacklogEntries(data, entries)

  // 1. The roadmap is written BEFORE any file moves. If this throws, the inbox
  //    is untouched and the next click retries the same batch.
  if (merged.added.length > 0) {
    writeFileSync(dataPath, JSON.stringify(merged.data, null, 2) + "\n", "utf-8")
  }

  // 2. Only then move the imported files. A move failure corrects the feature's
  //    `source` back to the inbox path instead of leaving a dangling pointer.
  let moved = 0
  let corrected = false
  for (const entry of entries) {
    const feature = merged.added.find((item) => item.source === entry.source)
    if (!feature) continue
    const from = path.join(root, entry.originalSource)
    const to = path.join(root, entry.source)
    try {
      mkdirSync(path.dirname(to), { recursive: true })
      renameSync(from, to)
      moved++
    } catch (error: any) {
      feature.source = entry.originalSource
      corrected = true
      warnings.push(`could not move ${entry.originalSource} to ${entry.source}: ${error?.message ?? error}`)
    }
  }
  if (corrected) writeFileSync(dataPath, JSON.stringify(merged.data, null, 2) + "\n", "utf-8")

  return {
    ok: true,
    added: merged.added.length,
    skipped: merged.skipped,
    moved,
    sources,
    features: merged.added.map((feature) => feature.title),
    warnings,
    message: "ok",
  }
}
