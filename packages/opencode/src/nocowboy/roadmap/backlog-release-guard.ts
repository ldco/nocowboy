// Backlog inbox objects to a released version, and the report that makes the
// object visible.
//
// A backlog ticket is queued work: `docs/backlog/<release>/ticket.md` is read by
// the import button and becomes a roadmap feature. A ticket for a release that
// has already shipped is neither queued nor in flight — it is a leftover that
// makes finished work look pending forever. 2026-11-15: five tickets for v1.27.8
// sat in `docs/backlog/1.27.8/` after the release commit, and every gate was
// green because none of them compared the inbox to the release authority.
//
// Authority is the last version row in `docs/roadmap.json` that carries prose —
// a tag imported by tag only is not a release claim (ADR-030). A young project
// with no claimed release has no authority, so nothing is refused there.
//
// Dependency direction: this module imports `backlog-scope` only. `backlog-import`
// imports it, never the other way around — the reverse would be a cycle.

import { compareVersions, releaseDirName, versionTag } from "./backlog-scope"

export const BACKLOG_DIR = "docs/backlog"
export const BACKLOG_WORKING_DIR = "docs/backlog/working"

export interface ReleaseVersionRow {
  tag?: unknown
  description?: unknown
}

/**
 * The release that has actually been claimed as shipped: the last version row
 * with a non-empty description, normalized to a tag (`v1.27.8`). Undefined when
 * nothing has been claimed.
 */
export function releaseAuthority(versions: ReadonlyArray<ReleaseVersionRow> | undefined): string | undefined {
  let last: string | undefined
  for (const row of versions ?? []) {
    if (!row || typeof row.tag !== "string") continue
    if (typeof row.description !== "string" || row.description.trim() === "") continue
    const tag = versionTag(row.tag)
    if (tag) last = tag
  }
  return last
}

/** True when `version` belongs to a release at or below the shipped authority. */
export function isReleasedVersion(version: string | undefined, authority: string | undefined): boolean {
  if (!version || !authority) return false
  const tag = versionTag(version) ?? version
  return compareVersions(tag, authority) <= 0
}

/** The release folder of a repo-relative ticket: `docs/backlog/1.27.8/x.md` -> `1.27.8`. */
function releaseFolderOf(file: string): string | undefined {
  const scoped = file.slice(BACKLOG_DIR.length + 1)
  return scoped.includes("/") ? scoped.slice(0, scoped.indexOf("/")) : undefined
}

/**
 * The finding for one ticket, or undefined when its place is legitimate: a root
 * ticket belongs to the next release, and a release folder newer than the
 * authority is future work.
 */
export function releasedTicketIssue(file: string, authority: string | undefined): string | undefined {
  if (!authority) return undefined
  const folder = releaseFolderOf(file)
  if (!folder) return undefined
  const version = versionTag(folder)
  if (!version || !isReleasedVersion(version, authority)) return undefined
  const release = releaseDirName(version)
  return (
    `backlog ticket ${file} is queued for v${release}, but that release is already shipped ` +
    `(release authority v${releaseDirName(authority)}); move it to ${BACKLOG_DIR}/finished/${release}/ ` +
    `or retag it to the next release`
  )
}

/** A batch refusal: every ticket in the batch targets a shipped release. */
export interface ShippedInboxRefusal {
  /** How many tickets in the batch are queued for a shipped release. */
  count: number
  /** Release folder they are queued for, without the `v` prefix. */
  release: string
  /** Human-readable reason; the roadmap was not written. */
  message: string
}

/**
 * ADR-030, import side: one shipped-release ticket refuses the whole batch,
 * before any write. Kept here so the importer keeps one decision point.
 */
export function shippedInboxRefusal(input: {
  entries: ReadonlyArray<{ version?: string }>
  versions: ReadonlyArray<ReleaseVersionRow> | undefined
}): ShippedInboxRefusal | undefined {
  const authority = releaseAuthority(input.versions)
  const shipped = input.entries.filter((entry) => isReleasedVersion(entry.version, authority))
  if (shipped.length === 0) return undefined
  const release = releaseDirName(shipped[0]!.version ?? "")
  return {
    count: shipped.length,
    release,
    message:
      `${BACKLOG_DIR}/${release}/ is already shipped (release authority v${releaseDirName(authority ?? "")}); ` +
      `move ${shipped.length} ticket(s) to ${BACKLOG_DIR}/finished/${release}/ or retag them to the next release. ` +
      `Nothing was imported.`,
  }
}
