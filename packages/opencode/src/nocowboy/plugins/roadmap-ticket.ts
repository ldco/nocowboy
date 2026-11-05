// Ticket files behind the Roadmap tab.
//
// A roadmap row is an id; the readable ticket is a markdown file on disk. The
// mapping is deliberately explicit and ordered:
//
//   1. the feature's `source` field (a repo-relative backlog file);
//   2. the canonical `docs/features/<id>.md`;
//   3. `<id>.md` under the plans/reference trees and the human backlog.
//
// The modal must never guess silently: `readTicket` reports `missing`, `empty`
// and `error` separately so the UI can offer the right action instead of
// rendering a blank box.
//
// Everything that touches the filesystem is async here. Reading a large ticket
// happens off the render path, and creating one writes through `mkdir` first.

import { existsSync, readdirSync, type Dirent } from "node:fs"
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import type { FileOrigin } from "@/nocowboy/components/workbench"
import { readRoadmapMerged, type RoadmapFeature } from "@/nocowboy/roadmap/archive"
import { normalizeStatus } from "@/nocowboy/roadmap/status"

/** Directories searched for an `<id>.md` ticket when `source` is absent. */
const TICKET_SEARCH_ROOTS = [
  "docs/features",
  "docs/plans/working",
  "docs/plans/finished",
  "docs/reference",
]

/** Recursive roots: the human backlog and the whole plans tree. */
const RECURSIVE_SEARCH_ROOTS = ["docs/backlog", "docs/plans"]

/** How deep a recursive ticket lookup may walk. */
const MAX_SEARCH_DEPTH = 5

export type TicketStatus = "ok" | "empty" | "missing" | "error"

export interface TicketRead {
  status: TicketStatus
  /** Absolute path of the ticket file, when it was found. */
  path?: string
  /** Repo-relative path, for the footer and error messages. */
  relative?: string
  content?: string
  /** File timestamps as ISO strings, used when the roadmap has none. */
  created?: string
  updated?: string
  /** The canonical path the "create" action writes. */
  expected?: string
  error?: string
}

export interface TicketMeta {
  id: string
  title: string
  /** Raw roadmap status (`planned`, `in_progress`, …), when known. */
  status?: string
  agent?: string
  /** Roadmap dates first, file timestamps second. */
  created?: string
  updated?: string
  path?: string
  relative?: string
}

/** Reject ids that could escape the ticket directory. */
export function isSafeTicketID(id: string): boolean {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) return false
  if (id.includes("..")) return false
  if (id.endsWith(".lock")) return false
  return true
}

function isInside(root: string, file: string): boolean {
  const relative = path.relative(root, file)
  return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative)
}

/** The canonical ticket path written when a roadmap row has no file yet. */
export function defaultTicketPath(root: string, id: string): string {
  return path.join(root, "docs", "features", `${id}.md`)
}

/** The merged roadmap feature behind an id, if it is still on record. */
export function ticketFeature(root: string, id: string): RoadmapFeature | undefined {
  const merged = readRoadmapMerged(root)
  return merged.data?.features?.find((feature) => feature?.id === id)
}

function firstString(source: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = source[key]
    if (typeof value === "string" && value.trim().length > 0) return value.trim()
  }
  return undefined
}

function findNamed(directory: string, basename: string, depth: number): string | undefined {
  if (depth < 0) return undefined
  let entries: Dirent[]
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return undefined
  }
  for (const entry of entries) {
    if (entry.isFile() && entry.name.toLowerCase() === basename.toLowerCase()) {
      return path.join(directory, entry.name)
    }
  }
  if (depth === 0) return undefined
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const found = findNamed(path.join(directory, entry.name), basename, depth - 1)
    if (found) return found
  }
  return undefined
}

/**
 * Resolve the file for a roadmap item.
 *
 * `source` wins because a feature imported from the backlog keeps pointing at
 * the human-authored ticket. The canonical feature doc is second; the recursive
 * fallback covers archived backlog files whose id no longer matches the folder.
 */
export function resolveTicketPath(root: string, id: string): string | undefined {
  if (!isSafeTicketID(id)) return undefined

  const feature = ticketFeature(root, id)
  const source = typeof feature?.source === "string" ? feature.source.trim() : ""
  if (source) {
    const candidate = path.resolve(root, source)
    if (isInside(root, candidate) && existsSync(candidate)) return candidate
  }

  const basename = `${id}.md`
  for (const directory of TICKET_SEARCH_ROOTS) {
    const candidate = path.join(root, directory, basename)
    if (existsSync(candidate)) return candidate
  }

  for (const directory of RECURSIVE_SEARCH_ROOTS) {
    const found = findNamed(path.join(root, directory), basename, MAX_SEARCH_DEPTH)
    if (found) return found
  }
  return undefined
}

/** Read the full ticket, preserving markdown exactly (only CRLF is normalised). */
export async function readTicket(root: string, id: string): Promise<TicketRead> {
  const expected = path.relative(root, defaultTicketPath(root, id))
  const file = resolveTicketPath(root, id)
  if (!file) return { status: "missing", expected }

  try {
    const [content, info] = await Promise.all([readFile(file, "utf8"), stat(file)])
    const created = info.birthtimeMs > 0 ? info.birthtime.toISOString() : info.mtime.toISOString()
    return {
      status: content.trim().length > 0 ? "ok" : "empty",
      path: file,
      relative: path.relative(root, file),
      content: content.replace(/\r\n/g, "\n"),
      created,
      updated: info.mtime.toISOString(),
      expected,
    }
  } catch (error) {
    return {
      status: "error",
      path: file,
      relative: path.relative(root, file),
      expected,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Roadmap metadata for the modal bar. The roadmap is the source of truth for
 * status and title; timestamps fall back to the ticket file, because most
 * features never carried explicit created/updated fields.
 */
export function ticketMeta(root: string, id: string, ticket?: TicketRead): TicketMeta {
  const feature = ticketFeature(root, id)
  const review = feature?.review
  const record = (feature ?? {}) as Record<string, unknown>
  const status = normalizeStatus(record.status)
  return {
    id,
    title: typeof feature?.title === "string" && feature.title.trim() ? feature.title.trim() : id,
    ...(status ? { status } : {}),
    ...(firstString(record, ["agent", "assigned_agent", "assignee", "owner", "worker"])
      ? { agent: firstString(record, ["agent", "assigned_agent", "assignee", "owner", "worker"])! }
      : {}),
    created:
      firstString(record, ["created_at", "created", "started_at"]) ??
      review?.started_at ??
      ticket?.created,
    updated:
      firstString(record, ["updated_at", "updated", "completed_at"]) ??
      review?.completed_at ??
      review?.audit?.at ??
      ticket?.updated,
    ...(ticket?.path ? { path: ticket.path } : {}),
    ...(ticket?.relative ? { relative: ticket.relative } : {}),
  }
}

/** Editor origin for a roadmap ticket: the file plus its roadmap metadata. */
export function toOrigin(root: string, id: string, ticket?: TicketRead): FileOrigin {
  const meta = ticketMeta(root, id, ticket)
  return {
    kind: "ticket",
    id,
    title: meta.title,
    ...(meta.status ? { status: meta.status } : {}),
    ...(meta.agent ? { agent: meta.agent } : {}),
    ...(meta.created ? { created: meta.created } : {}),
    ...(meta.updated ? { updated: meta.updated } : {}),
  }
}

/**
 * Create the canonical ticket file. Never overwrite an existing one: if another
 * process won the race the caller re-reads and shows that file instead.
 */
export async function createTicketFile(
  root: string,
  id: string,
  input: { title?: string; status?: string; notes?: string; subfeatures?: string[] },
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  if (!isSafeTicketID(id)) return { ok: false, error: "invalid id" }
  const file = defaultTicketPath(root, id)
  const feature = (ticketFeature(root, id) ?? {}) as Record<string, unknown>
  const notes =
    input.notes ??
    (typeof feature.notes === "string" && feature.notes.trim() ? feature.notes.trim() : undefined)
  const subfeatures =
    input.subfeatures ??
    (Array.isArray(feature.subfeatures)
      ? feature.subfeatures.filter((value): value is string => typeof value === "string")
      : undefined)
  const lines = [
    `# ${input.title?.trim() || id}`,
    "",
    `- ID: \`${id}\``,
    `- Status: ${input.status ?? "planned"}`,
  ]
  if (notes) lines.push("", "## Описание", "", notes)
  if (subfeatures?.length) lines.push("", "## Подзадачи", "", ...subfeatures.map((value) => `- ${value}`))
  lines.push("", "## Заметки", "")

  try {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, lines.join("\n"), { encoding: "utf8", flag: "wx" })
    return { ok: true, path: file }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** `2026-11-04T…` → `04.11.26`, the short form used in the modal bar. */
export function formatTicketDate(value: string | undefined): string | undefined {
  if (!value) return undefined
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const day = String(date.getDate()).padStart(2, "0")
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const year = String(date.getFullYear()).slice(-2)
  return `${day}.${month}.${year}`
}
