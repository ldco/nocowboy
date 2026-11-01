// One-click backlog → roadmap import.
//
// The direction is fixed and one-way: humans write `docs/BACKLOG.md` and
// `docs/human_backlog/` (ideas, research, TODO). `docs/roadmap.json` is the
// plan. This module reads the human files, turns every item into a roadmap
// feature with status "planned", and never touches the sources — importing is
// not archiving. Re-running it is safe: entries already in the roadmap (by title
// or id) are skipped.
//
// Synchronous on purpose: it runs behind a TUI button and a CLI command on a
// handful of small markdown files. A background task would only make the click
// non-deterministic.

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import path from "node:path"

export interface BacklogEntry {
  /** Stable slug, used as the roadmap feature id (made unique at merge time). */
  id: string
  title: string
  notes?: string
  /** Repo-relative origin, e.g. `docs/BACKLOG.md`. */
  source: string
}

export interface RoadmapFeature {
  id: string
  title: string
  status: string
  version?: string
  notes?: string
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
  /** Sources that were read (repo-relative). */
  sources: string[]
  /** Titles that were added. */
  features: string[]
  message: string
}

const GENERIC_SECTION = /^(идеи|идея|ideas|idea|backlog|бэклог|задачи|tasks|todo|todo list)$/i
const CHECKBOX = /^[-*]\s+\[( |x|X)\]\s+(.+)$/
const BULLET = /^[-*]\s+(.+)$/
const H3 = /^###\s+(.+)$/
const H2 = /^##\s+(.+)$/
const H1 = /^#\s+(.+)$/m
const NOTES_LIMIT = 800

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

function capNotes(text: string): string | undefined {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  if (trimmed.length <= NOTES_LIMIT) return trimmed
  return trimmed.slice(0, NOTES_LIMIT).trimEnd() + "…"
}

function entry(title: string, source: string, body?: string): BacklogEntry | undefined {
  const clean = title.trim().replace(/\s+/g, " ")
  if (!clean) return undefined
  const notes = body ? capNotes(body) : undefined
  return { id: slugifyTitle(clean), title: clean, ...(notes ? { notes } : {}), source }
}

/** Items from a generic container (`## Идеи`): H3 headings or top-level bullets. */
function parseContainer(body: string[], source: string): BacklogEntry[] {
  const out: BacklogEntry[] = []
  let heading: { title: string; body: string[] } | undefined
  const flush = () => {
    if (!heading) return
    const item = entry(heading.title, source, heading.body.join("\n"))
    if (item) out.push(item)
    heading = undefined
  }
  for (const line of body) {
    const h3 = H3.exec(line)
    if (h3) {
      flush()
      heading = { title: h3[1], body: [] }
      continue
    }
    if (heading) {
      heading.body.push(line)
      continue
    }
    const checkbox = CHECKBOX.exec(line)
    if (checkbox) {
      // Checked boxes are done ideas — importing them as planned work would
      // resurrect finished items.
      if (checkbox[1].toLowerCase() === "x") continue
      const item = entry(checkbox[2], source)
      if (item) out.push(item)
      continue
    }
    const bullet = BULLET.exec(line)
    if (bullet) {
      const item = entry(bullet[1], source)
      if (item) out.push(item)
    }
  }
  flush()
  return out
}

/**
 * Parse `docs/BACKLOG.md`.
 *
 * Shape: one entry per `## Heading`; a generic container (`## Идеи`) instead
 * groups entries as `### Subheadings` or top-level `- bullets` / `- [ ]` boxes.
 * Prose under a real heading becomes the feature notes.
 */
export function parseBacklogMarkdown(text: string, source = "docs/BACKLOG.md"): BacklogEntry[] {
  const lines = text.split(/\r?\n/)
  const out: BacklogEntry[] = []
  let section: { title: string; body: string[] } | undefined
  const flush = () => {
    if (!section) return
    if (GENERIC_SECTION.test(section.title.trim())) {
      out.push(...parseContainer(section.body, source))
    } else {
      const item = entry(section.title, source, section.body.join("\n"))
      if (item) out.push(item)
    }
    section = undefined
  }
  for (const line of lines) {
    const h2 = H2.exec(line)
    if (h2) {
      flush()
      section = { title: h2[1], body: [] }
      continue
    }
    if (section) section.body.push(line)
  }
  flush()
  return out
}

/** One entry per markdown file; the first `# Heading` names it. */
export function parseHumanBacklogFile(input: { name: string; text: string; source: string }): BacklogEntry | undefined {
  const stem = input.name.replace(/\.md$/i, "")
  if (/^readme$/i.test(stem)) return undefined
  const h1 = H1.exec(input.text)
  const title = (h1?.[1] ?? stem.replace(/[-_]+/g, " ")).trim()
  const body = h1 ? input.text.replace(H1, "").trim() : input.text.trim()
  const item = entry(title, input.source, body)
  if (!item) return undefined
  // The filename is the stable key even when the heading is edited.
  const id = slugifyTitle(stem)
  return id ? { ...item, id } : item
}

export interface MergeResult {
  data: RoadmapData
  added: RoadmapFeature[]
  skipped: number
}

/**
 * Append entries as `planned` features. Dedupe is by title (case/punctuation
 * insensitive) — re-clicking the button must never duplicate work.
 *
 * Imported items get NO version: importing ideas must not silently attribute
 * them to a release. The roadmap renders versionless planned features under
 * "Unscheduled" until a human schedules them.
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
    }
    features.push(feature)
    ids.add(id)
    titles.add(key)
    added.push(feature)
  }

  return { data: { ...data, features }, added, skipped }
}

function walkMarkdown(dir: string, prefix = ""): string[] {
  const out: string[] = []
  for (const name of readdirSync(path.join(dir, prefix)).sort()) {
    if (name.startsWith(".") || name === "node_modules") continue
    const rel = prefix ? path.join(prefix, name) : name
    const full = path.join(dir, rel)
    if (statSync(full).isDirectory()) {
      out.push(...walkMarkdown(dir, rel))
      continue
    }
    if (/\.md$/i.test(name)) out.push(rel)
  }
  return out
}

/** Read the human backlog directories that are live (never `docs/legacy/*`). */
function backlogEntries(root: string): { entries: BacklogEntry[]; sources: string[] } {
  const entries: BacklogEntry[] = []
  const sources: string[] = []

  const backlog = path.join(root, "docs", "BACKLOG.md")
  if (existsSync(backlog)) {
    entries.push(...parseBacklogMarkdown(readFileSync(backlog, "utf-8"), "docs/BACKLOG.md"))
    sources.push("docs/BACKLOG.md")
  }

  for (const dirName of ["human_backlog", "human-backlog"]) {
    const dir = path.join(root, "docs", dirName)
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue
    let read = false
    for (const rel of walkMarkdown(dir)) {
      const source = `docs/${dirName}/${rel.split(path.sep).join("/")}`
      const item = parseHumanBacklogFile({
        name: path.basename(rel),
        text: readFileSync(path.join(dir, rel), "utf-8"),
        source,
      })
      if (item) entries.push(item)
      read = true
    }
    if (read) sources.push(`docs/${dirName}/`)
  }

  return { entries, sources }
}

export function formatImportResult(result: ImportResult): string {
  if (!result.ok) return `Backlog import failed: ${result.message}`
  if (result.sources.length === 0) {
    return "Backlog import: no docs/BACKLOG.md and no docs/human_backlog/ in this project — nothing to read."
  }

  const where = "docs/roadmap.json"
  if (result.added === 0 && result.skipped === 0) {
    return `Backlog import: nothing to import — ${result.sources.join(", ")} has no items.`
  }
  if (result.added === 0) {
    return `Backlog import: nothing new — all ${result.skipped} item(s) from ${result.sources.join(", ")} are already in ${where}.`
  }

  return [
    `Backlog import: added ${result.added} feature(s) to ${where}${result.skipped > 0 ? `, skipped ${result.skipped} already present` : ""}.`,
    "",
    ...result.features.map((title) => `  + ${title}`),
    "",
    `Sources: ${result.sources.join(", ")}. The files were not moved or edited.`,
  ].join("\n")
}

/**
 * Import everything from the human backlog into `docs/roadmap.json`.
 * Returns `ok: false` (never throws) when the roadmap is missing/unreadable, so
 * the TUI button and the CLI can report the exact reason.
 */
export function importBacklog(root: string): ImportResult {
  const empty = { ok: false, added: 0, skipped: 0, sources: [] as string[], features: [] as string[] }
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

  const { entries, sources } = backlogEntries(root)
  const merged = mergeBacklogEntries(data, entries)
  if (merged.added.length > 0) {
    writeFileSync(dataPath, JSON.stringify(merged.data, null, 2) + "\n", "utf-8")
  }

  return {
    ok: true,
    added: merged.added.length,
    skipped: merged.skipped,
    sources,
    features: merged.added.map((feature) => feature.title),
    message: "ok",
  }
}

/**
 * Regenerate ROADMAP.md/CHANGELOG.md after an import, using the project's own
 * generator when it ships one. Returns `skipped: true` for projects without
 * `scripts/generate-docs.ts` (the built-in CLI generator can do it later).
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
