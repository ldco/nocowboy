// Declared zone of a backlog ticket, and the path primitives both phases share.
//
// The touch map and the batch selector both need "does this item touch that
// path"; keeping normalization and zone parsing here means one implementation
// and one test file. The parse is a ticket FIELD, not a model guess: an explicit
// `zone:`/`files:` line wins, then the `## Точки кода`/`## Files` section and the
// YAML frontmatter (`related_files:`). The body is never a zone — PM4's doc-02
// ticket produced 35 "paths" from prose inline-code, including `.md`.
//
// Pure except `readDeclaredZone`, which reads one validated ticket path.

import { readFileSync } from "node:fs"
import path from "node:path"

export function normalizeEntry(value: string): string {
  let out = value.trim().replace(/\\/g, "/")
  out = out.replace(/^\.\//, "").replace(/^\/+/, "")
  if (!out) return ""
  const directory = out.endsWith("/")
  out = out.replace(/\/+$/, "")
  return directory ? out + "/" : out
}

/** Normalize a repo-relative file path (no trailing slash). */
export function normalizeTouchPath(value: string): string {
  return normalizeEntry(value).replace(/\/+$/, "")
}

/**
 * True when a declared entry covers `file`: the exact path, or the whole
 * subtree when the entry is a directory. Kept pure so zone matching has one
 * implementation for declared and changed paths.
 */
export function zoneCovers(entry: string, file: string): boolean {
  const e = normalizeEntry(entry)
  const f = normalizeTouchPath(file)
  if (!e || !f) return false
  const base = e.replace(/\/+$/, "")
  return f === base || f.startsWith(base + "/")
}

export function uniqueSorted(values: Iterable<string>): string[] {
  const set = new Set<string>()
  for (const value of values) {
    const normalized = normalizeEntry(value)
    if (normalized) set.add(normalized)
  }
  return [...set].sort()
}

const ZONE_SECTION = /^#{1,6}\s*(точки кода|code points?|files?|zone|declared zone|зона|файлы)(?:\s|$|:)/i
const HEADING = /^#{1,6}\s/
const EXPLICIT_ZONE = /^\s*(?:zone|touch|files?|declared zone|зона|файлы)\s*:\s*(.+)$/i
const INLINE_CODE = /`([^`\n]+)`/g
const PATH_LIKE = /^[A-Za-z0-9_.@-]+(?:\/[A-Za-z0-9_.@-]+)*\/?$/

function isPathLike(token: string): boolean {
  const value = token.trim()
  if (!value || value.includes(" ") || value.startsWith("/") || value.includes("\\")) return false
  if (value.includes("*") || value.includes("?") || value.includes("<") || value.includes(">")) return false
  if (!PATH_LIKE.test(value)) return false
  return value.includes("/") || /\.[A-Za-z0-9]+$/.test(value)
}

function pathsIn(text: string): string[] {
  const out: string[] = []
  for (const match of text.matchAll(INLINE_CODE)) {
    const token = match[1] ?? ""
    if (isPathLike(token)) out.push(normalizeEntry(token))
  }
  return out
}

/** YAML frontmatter block at the very top of a ticket, or empty. */
function frontmatter(text: string): string | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  return match?.[1]
}

/** The path values of one YAML line: `[a, b]`, a scalar, or nothing. */
function yamlValues(raw: string): string[] {
  const value = raw.trim()
  if (!value) return []
  const inner = value.replace(/^\[/, "").replace(/\]$/, "")
  return inner
    .split(",")
    .map((item) => item.trim().replace(/^["']|["']$/g, ""))
    .filter((item) => item.length > 0 && !item.startsWith("#") && isPathLike(item))
    .map(normalizeEntry)
}

/**
 * The declared zone from the ticket's YAML frontmatter (`related_files:` /
 * `files:` / `zone:`), in either the inline (`[a, b]`) or block (`- a`) form.
 * Only the frontmatter is read: a key in the body is not a declaration.
 */
function frontmatterZone(text: string): string[] {
  const block = frontmatter(text)
  if (!block) return []
  const out: string[] = []
  let collecting = false
  for (const line of block.split(/\r?\n/)) {
    const key = /^\s*(related_files|files|zone)\s*:\s*(.*)$/i.exec(line)
    if (key) {
      collecting = true
      out.push(...yamlValues(key[2] ?? ""))
      continue
    }
    const item = /^\s*-\s*(.+)$/.exec(line)
    if (collecting && item) {
      out.push(...yamlValues(item[1] ?? ""))
      continue
    }
    // Any other key (or a blank line) ends the list.
    if (line.trim() === "" || /^\s*[A-Za-z_][\w-]*\s*:/.test(line)) collecting = false
  }
  return out
}

export function parseDeclaredZone(text: string): string[] {
  const lines = text.split(/\r?\n/)
  const explicit: string[] = []
  for (const line of lines) {
    const match = EXPLICIT_ZONE.exec(line)
    if (match) explicit.push(...pathsIn(match[1] ?? ""))
  }
  const section: string[] = []
  let inside = false
  let sectionLevel = 0
  for (const line of lines) {
    const heading = /^(#{1,6})\s/.exec(line)
    if (heading) {
      const hashes = heading[1]
      if (!hashes) throw new Error(`declared zone: heading has no level: ${line.trim()}`)
      const level = hashes.length
      if (inside && level <= sectionLevel) inside = false
      if (!inside && ZONE_SECTION.test(line)) {
        inside = true
        sectionLevel = level
        continue
      }
    }
    if (inside && !HEADING.test(line)) section.push(...pathsIn(line))
  }
  // An explicit `zone:`/`files:` line is the strongest declaration and wins;
  // otherwise the section and the frontmatter are both declarations. The body
  // is never a zone: prose inline-code is not a filesystem claim (PM4's
  // doc-02 parsed 35 "paths", including `.md`).
  const declared = explicit.length > 0 ? explicit : [...section, ...frontmatterZone(text)]
  return uniqueSorted(declared)
}

/**
 * Read the declared zone of a ticket. `source` comes from the roadmap and is
 * validated to stay inside the repo: a malformed roadmap must not turn into an
 * arbitrary file read.
 */
export function readDeclaredZone(root: string, source: string | undefined): string[] {
  if (!source) return []
  const relative = source.replace(/\\/g, "/")
  if (path.isAbsolute(relative) || relative.split("/").includes("..")) return []
  const rootPath = path.resolve(root)
  const file = path.resolve(rootPath, relative)
  if (file !== rootPath && !file.startsWith(rootPath + path.sep)) return []
  try {
    return parseDeclaredZone(readFileSync(file, "utf8"))
  } catch {
    return []
  }
}
