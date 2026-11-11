// Deterministic batch touch map.
//
// `depends_on` proves *declared* independence, not file independence. Two
// items with no declared dependency can still edit the same file, the same
// subsystem, or a file and its one-hop importer. A per-item reviewer cannot see
// that, and completion-audit (the whole-roadmap verifier) only sees it after both
// merges. This module is the cheap deterministic precheck in between:
//
//   - at batch selection it compares each ready item's *declared* zone (the
//     files/subsystem listed in its backlog ticket) and the previous touch map;
//   - after the workers it compares the *actual* changed paths from `git diff`
//     plus their one-hop import-graph neighbours.
//
// The only inputs are git diff output, graph edges and declared fields. There
// is no model, no heuristic scoring and no randomness: the same tree always
// produces the same map (stable ordering everywhere, see `serializeTouchMap`).
//
// The map is the single source for the 1.27.0 `batch-review` interaction
// surface: `interactionSurface()` is the one function that turns map data into
// the windows/overlaps a reviewer reads. Neither phase re-implements the
// overlap rule.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { buildImportGraph, listSourceFiles } from "@/nocowboy/knowledge-graph/importer"

/**
 * The reason two items interact. Every pair gets exactly one, so "no overlap"
 * is recorded too — a missing reason is never a silent pass.
 */
type TouchReason = "no overlap" | "shared file" | "shared neighbor" | "declared dependency"

/** One item's declared and observed zone. */
export interface TouchItemInput {
  id: string
  /**
   * Declared zone: repo-relative files or subsystem directories (a trailing
   * slash marks the item as covering the directory). Read from the item's
   * ticket and the previous touch map.
   */
  declared?: readonly string[]
  /** Actual changed paths from `git diff --name-status` (repo-relative). */
  changed?: readonly string[]
  /** Declared `depends_on` ids. */
  dependsOn?: readonly string[]
}

interface TouchMapInput {
  /** Items in roadmap/queue order. Duplicate ids are rejected. */
  items: readonly TouchItemInput[]
  /**
   * One-hop import-graph neighbours per file (both directions), repo-relative.
   * `importNeighbors()` builds it from the tree; pure callers pass a fixture.
   */
  neighbors?: Readonly<Record<string, readonly string[]>>
  /** Maximum items per parallel window. Values below 1 are clamped to 1. */
  width: number
}

interface TouchItemMap {
  id: string
  /** Declared + changed paths, normalized and sorted. */
  zone: string[]
  /** `zone` expanded by one-hop graph neighbours, normalized and sorted. */
  expanded: string[]
}

interface TouchOverlap {
  /** Item that appears earlier in the input order. */
  a: string
  /** Item that appears later in the input order. */
  b: string
  reason: TouchReason
  /**
   * Intersecting paths for `shared file` / `shared neighbor`; empty for
   * `declared dependency` and `no overlap`. Sorted.
   */
  files: string[]
}

export interface TouchMap {
  version: 1
  /** Items in input order. */
  items: TouchItemMap[]
  /** Every unordered pair, in stable input order, each with exactly one reason. */
  pairs: TouchOverlap[]
  /**
   * Parallel windows: items in one window may run (or merge) together. An item
   * whose zone overlaps an earlier item is placed in a later window, so
   * overlapping work is serialized instead of concurrent.
   */
  windows: string[][]
}

/** What the 1.27.0 `batch-review` reads: the same windows, no duplicate rule. */
export interface InteractionSurface {
  version: 1
  windows: string[][]
  /** Overlapping pairs only; `no overlap` pairs carry no interaction. */
  overlaps: TouchOverlap[]
}

/** Repo-relative location of the last computed map (the worktrees dir is git-excluded). */
export const TOUCH_MAP_STATE_PATH = ".nocowboy/worktrees/.touch-map.json"

function normalizeEntry(value: string): string {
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

function uniqueSorted(values: Iterable<string>): string[] {
  const set = new Set<string>()
  for (const value of values) {
    const normalized = normalizeEntry(value)
    if (normalized) set.add(normalized)
  }
  return [...set].sort()
}

/** Paths covered by both zones, narrowed to the concrete path when one side is a directory. */
function directHits(a: readonly string[], b: readonly string[]): string[] {
  const hits = new Set<string>()
  for (const left of a) {
    for (const right of b) {
      if (zoneCovers(left, right)) hits.add(normalizeTouchPath(right))
      else if (zoneCovers(right, left)) hits.add(normalizeTouchPath(left))
    }
  }
  return [...hits].sort()
}

function expandedZone(zone: readonly string[], neighbors: Readonly<Record<string, readonly string[]>>): string[] {
  const out = new Set<string>(zone.map(normalizeTouchPath))
  for (const entry of zone) {
    const file = normalizeTouchPath(entry)
    for (const neighbor of neighbors[file] ?? []) {
      const normalized = normalizeTouchPath(neighbor)
      if (normalized) out.add(normalized)
    }
  }
  return [...out].sort()
}

function clampWidth(width: number): number {
  const value = Math.floor(width)
  return Number.isFinite(value) && value >= 1 ? value : 1
}

/**
 * Compute the deterministic touch map. Pure: no filesystem, no clock, no model.
 *
 * Pair reasons, in priority order:
 *   1. `declared dependency` — one item's `depends_on` names the other;
 *   2. `shared file` — the zones cover a common path (declared or changed);
 *   3. `shared neighbor` — the zones' one-hop expansions intersect;
 *   4. `no overlap`.
 */
export function buildTouchMap(input: TouchMapInput): TouchMap {
  const width = clampWidth(input.width)
  const neighbors = input.neighbors ?? {}
  const seen = new Set<string>()
  for (const item of input.items) {
    if (!item.id) throw new Error("touch map: every item needs an id")
    if (seen.has(item.id)) throw new Error(`touch map: duplicate item "${item.id}"`)
    seen.add(item.id)
  }

  const entries = input.items.map((item) => {
    const zone = uniqueSorted([...(item.declared ?? []), ...(item.changed ?? [])])
    return { id: item.id, zone, expanded: expandedZone(zone, neighbors), dependsOn: item.dependsOn ?? [] }
  })
  const items: TouchItemMap[] = entries.map(({ id, zone, expanded }) => ({ id, zone, expanded }))

  const pairs: TouchOverlap[] = []
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const left = entries[i]
      const right = entries[j]
      const depends = left.dependsOn.includes(right.id) || right.dependsOn.includes(left.id)
      if (depends) {
        pairs.push({ a: left.id, b: right.id, reason: "declared dependency", files: [] })
        continue
      }
      const direct = directHits(left.zone, right.zone)
      if (direct.length > 0) {
        pairs.push({ a: left.id, b: right.id, reason: "shared file", files: direct })
        continue
      }
      const shared = new Set(right.expanded)
      const adjacent = left.expanded.filter((file) => shared.has(file)).sort()
      if (adjacent.length > 0) {
        pairs.push({ a: left.id, b: right.id, reason: "shared neighbor", files: adjacent })
        continue
      }
      pairs.push({ a: left.id, b: right.id, reason: "no overlap", files: [] })
    }
  }

  // A pair is a conflict unless it is explicitly "no overlap". Build the
  // adjacency once so window placement is O(items * windows).
  const conflicts = new Map<string, Set<string>>()
  for (const pair of pairs) {
    if (pair.reason === "no overlap") continue
    const from = conflicts.get(pair.a) ?? new Set<string>()
    const to = conflicts.get(pair.b) ?? new Set<string>()
    from.add(pair.b)
    to.add(pair.a)
    conflicts.set(pair.a, from)
    conflicts.set(pair.b, to)
  }
  const windows: string[][] = []
  for (const item of items) {
    let placed = false
    for (const window of windows) {
      if (window.length >= width) continue
      if (window.every((other) => !conflicts.get(item.id)?.has(other))) {
        window.push(item.id)
        placed = true
        break
      }
    }
    if (!placed) windows.push([item.id])
  }

  return { version: 1, items, pairs, windows }
}

/**
 * The 1.27.0 `batch-review` surface: the map's windows and the pairs that
 * actually interact. This is the only place the two are derived, so the
 * reviewer and the harness cannot drift apart.
 */
export function interactionSurface(map: TouchMap): InteractionSurface {
  return {
    version: 1,
    windows: map.windows.map((window) => [...window]),
    overlaps: map.pairs.filter((pair) => pair.reason !== "no overlap").map((pair) => ({ ...pair, files: [...pair.files] })),
  }
}

/** Stable JSON for persistence and determinism tests. */
export function serializeTouchMap(map: TouchMap): string {
  const canonical = {
    version: 1,
    items: map.items.map((item) => ({ id: item.id, zone: [...item.zone].sort(), expanded: [...item.expanded].sort() })),
    pairs: map.pairs.map((pair) => ({ a: pair.a, b: pair.b, reason: pair.reason, files: [...pair.files].sort() })),
    windows: map.windows.map((window) => [...window]),
  }
  return JSON.stringify(canonical, null, 2) + "\n"
}

/**
 * Parse a persisted map. Returns undefined for anything that is not a complete
 * version-1 map: a corrupt state file must degrade to "no previous map", never
 * to a half-read one that silently drops overlaps.
 */
export function parseTouchMap(text: string): TouchMap | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!raw || typeof raw !== "object") return undefined
  const candidate = raw as { version?: unknown; items?: unknown; pairs?: unknown; windows?: unknown }
  if (candidate.version !== 1 || !Array.isArray(candidate.items) || !Array.isArray(candidate.pairs) || !Array.isArray(candidate.windows)) {
    return undefined
  }
  const items: TouchItemMap[] = []
  for (const item of candidate.items) {
    if (!item || typeof item !== "object") return undefined
    const value = item as { id?: unknown; zone?: unknown; expanded?: unknown }
    if (typeof value.id !== "string" || value.id.length === 0) return undefined
    if (!Array.isArray(value.zone) || !Array.isArray(value.expanded)) return undefined
    items.push({
      id: value.id,
      zone: value.zone.filter((entry): entry is string => typeof entry === "string"),
      expanded: value.expanded.filter((entry): entry is string => typeof entry === "string"),
    })
  }
  const reasons: TouchReason[] = ["no overlap", "shared file", "shared neighbor", "declared dependency"]
  const pairs: TouchOverlap[] = []
  for (const pair of candidate.pairs) {
    if (!pair || typeof pair !== "object") return undefined
    const value = pair as { a?: unknown; b?: unknown; reason?: unknown; files?: unknown }
    if (typeof value.a !== "string" || typeof value.b !== "string") return undefined
    if (typeof value.reason !== "string" || !reasons.includes(value.reason as TouchReason)) return undefined
    if (!Array.isArray(value.files)) return undefined
    pairs.push({
      a: value.a,
      b: value.b,
      reason: value.reason as TouchReason,
      files: value.files.filter((entry): entry is string => typeof entry === "string"),
    })
  }
  const windows: string[][] = []
  for (const window of candidate.windows) {
    if (!Array.isArray(window)) return undefined
    windows.push(window.filter((entry): entry is string => typeof entry === "string"))
  }
  return { version: 1, items, pairs, windows }
}

/** Persist the map for the next batch and for 1.27.0 batch-review. Best-effort. */
export function writeTouchMapState(root: string, map: TouchMap): { ok: boolean; path: string; error?: string } {
  const file = path.join(root, TOUCH_MAP_STATE_PATH)
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, serializeTouchMap(map), "utf8")
    return { ok: true, path: file }
  } catch (error) {
    return { ok: false, path: file, error: error instanceof Error ? error.message : String(error) }
  }
}

/** Read the previous map, or undefined when none exists / it is unreadable. */
export function readTouchMapState(root: string): TouchMap | undefined {
  const file = path.join(root, TOUCH_MAP_STATE_PATH)
  if (!existsSync(file)) return undefined
  try {
    return parseTouchMap(readFileSync(file, "utf8"))
  } catch {
    return undefined
  }
}

/** The changed paths of every item in the previous map, keyed by item id. */
export function previousChangedPaths(root: string): Record<string, string[]> {
  const map = readTouchMapState(root)
  if (!map) return {}
  const out: Record<string, string[]> = {}
  for (const item of map.items) out[item.id] = [...item.zone]
  return out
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

/**
 * Extract an item's declared zone from its backlog ticket.
 *
 * The declared zone is a ticket field, not a model guess: explicit
 * `zone:`/`files:` lines first, then the inline-code paths under a
 * `## Точки кода` / `## Files` / `## Zone` heading. Without such a section the
 * whole ticket's inline-code paths are used, so an older ticket still narrows
 * the batch. Wildcards and absolute paths are dropped — the zone must be
 * concrete to be deterministic.
 */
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
  const picked = explicit.length > 0 ? explicit : section.length > 0 ? section : pathsIn(text)
  return uniqueSorted(picked)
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

/**
 * One-hop import neighbours for the given files, both directions (importers and
 * imported). Deterministic: the tree is walked in sorted order and every list is
 * sorted. Worktree copies under `.nocowboy/` are excluded so a batch worktree
 * cannot pollute the trunk graph.
 */
export function importNeighbors(root: string, files: readonly string[]): Record<string, string[]> {
  const interested = new Set(files.map(normalizeTouchPath).filter(Boolean))
  if (interested.size === 0) return {}
  const sources = listSourceFiles(root).filter((file) => !file.startsWith(".nocowboy/") && !file.startsWith(".worktrees/"))
  const graph = buildImportGraph(root, sources)
  const adjacency = new Map<string, Set<string>>()
  const add = (from: string, to: string) => {
    if (from === to) return
    const key = normalizeTouchPath(from)
    const value = normalizeTouchPath(to)
    if (!key || !value) return
    const peers = adjacency.get(key) ?? new Set<string>()
    peers.add(value)
    adjacency.set(key, peers)
  }
  for (const edge of graph.edges) {
    if (edge.kind !== "import") continue
    if (!interested.has(edge.from) && !interested.has(edge.to)) continue
    add(edge.from, edge.to)
    add(edge.to, edge.from)
  }
  const out: Record<string, string[]> = {}
  for (const [key, peers] of [...adjacency.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    out[key] = [...peers].sort()
  }
  return out
}

/** Compact deterministic lines for tool output. */
export function renderInteractionSurface(surface: InteractionSurface): string[] {
  const lines = [`windows: ${surface.windows.length}${surface.windows.length ? ` (${surface.windows.map((window) => window.join(", ")).join(" | ")})` : ""}`]
  for (const overlap of surface.overlaps) {
    const detail = overlap.files.length > 0 ? ` (${overlap.files.join(", ")})` : ""
    lines.push(`  ${overlap.a} <-> ${overlap.b}: ${overlap.reason}${detail}`)
  }
  return lines
}
