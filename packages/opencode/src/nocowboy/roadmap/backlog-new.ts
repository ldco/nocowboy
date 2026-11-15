// Create one backlog ticket from the canonical template.
//
// The backlog is the human input to the roadmap: one markdown file per idea,
// imported (not hand-copied) into `docs/roadmap.json` by `nocowboy roadmap
// import`. This module is the writer the `nocowboy backlog new` command calls.
// It only ever writes inside `docs/backlog/<release>/` — the roadmap is the
// importer's job, never the scaffolder's.

import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { BACKLOG_DIR, releaseDirName, slugifyTitle, versionTag } from "./backlog-import"
import { isReleasedVersion, releaseAuthority } from "./backlog-release-guard"
import { loadRoadmapForImport } from "./roadmap-read"

interface CreateBacklogTicketInput {
  /** Repository root. */
  root: string
  /** Release the ticket belongs to: `1.24.0` or `v1.24.0`. */
  version: string
  /** Human title; the file name is its slug. */
  title: string
}

interface CreateBacklogTicketResult {
  ok: boolean
  /** Repo-relative path of the created file, when `ok`. */
  path?: string
  error?: string
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === "string" ? code : undefined
}

/** The ticket skeleton every backlog file starts from. */
function renderBacklogTicket(title: string, tag: string): string {
  return [
    `# ${title}`,
    "",
    "## Контекст",
    "",
    "## Что делает",
    "",
    "## Точки кода",
    "",
    "## AC",
    "",
    "**Priority:** P1",
    "",
    `**Version при импорте:** ${tag}`,
    "",
  ].join("\n")
}

/**
 * Write `docs/backlog/<release>/<slug>.md`. Refuses an existing file instead of
 * overwriting a human's ticket; `wx` makes the refusal atomic, not a race
 * between the existence check and the write.
 */
export function createBacklogTicket(input: CreateBacklogTicketInput): CreateBacklogTicketResult {
  const root = path.resolve(input.root)
  const title = input.title.trim().replace(/\s+/g, " ")
  if (title === "") return { ok: false, error: "a ticket title is required" }

  const tag = versionTag(input.version)
  if (!tag) {
    return {
      ok: false,
      error: `"${input.version}" is not a release version; expected x.y.z (for example 1.24.0)`,
    }
  }

  // ADR-030: the inbox is queued work. A ticket for a shipped release is a
  // leftover that makes finished work look pending; it belongs in `finished/`.
  const loaded = loadRoadmapForImport(root)
  const authority = loaded.ok
    ? releaseAuthority((loaded.data as { versions?: ReadonlyArray<{ tag?: unknown; description?: unknown }> }).versions)
    : undefined
  if (isReleasedVersion(tag, authority)) {
    const shipped = releaseDirName(tag)
    return {
      ok: false,
      error:
        `v${shipped} is already shipped (release authority v${releaseDirName(authority ?? "")}); ` +
        `create the ticket for the next release, or keep a post-mortem note in ${BACKLOG_DIR}/finished/${shipped}/`,
    }
  }

  const release = releaseDirName(tag)
  const slug = slugifyTitle(title)
  if (slug === "") return { ok: false, error: `title "${title}" produces an empty file name` }

  const relative = `${BACKLOG_DIR}/${release}/${slug}.md`
  const file = path.join(root, BACKLOG_DIR, release, `${slug}.md`)
  if (existsSync(file)) {
    return { ok: false, error: `${relative} already exists; choose another title or edit the existing ticket` }
  }

  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, renderBacklogTicket(title, tag), { encoding: "utf-8", flag: "wx" })
  } catch (error) {
    if (errorCode(error) === "EEXIST") {
      return { ok: false, error: `${relative} already exists; choose another title or edit the existing ticket` }
    }
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, error: `could not create ${relative}: ${message}` }
  }

  return { ok: true, path: relative }
}
