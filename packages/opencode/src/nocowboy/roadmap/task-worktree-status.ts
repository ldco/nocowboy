/**
 * `git status` / `git diff --name-status` parsing and the trunk-change
 * classification `finish` uses to decide what it may commit.
 *
 * Pure readers: no git process, no filesystem.
 */

import { BUILTIN_COMMIT_PATHS, isHarnessStatePath } from "./metadata"
import { isHumanBacklogPath } from "./task-worktree-paths"

/** Files a roadmap stage may leave dirty in the trunk and that `finish` commits. */
const ROADMAP_DOC_PATHS: readonly string[] = BUILTIN_COMMIT_PATHS

export interface StatusEntry {
  path: string
  /** Original path for a rename/copy; equal to `path` otherwise. */
  from?: string
  code: string
}

/** Parse `git status --porcelain` (v1) lines, including rename arrows. */
export function parseStatus(text: string): StatusEntry[] {
  const out: StatusEntry[] = []
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue
    const code = raw.slice(0, 2)
    let file = raw.slice(3).trim()
    if (!file) continue
    let from: string | undefined
    const arrow = " -> "
    const at = file.indexOf(arrow)
    if (at >= 0) {
      from = file.slice(0, at).trim()
      file = file.slice(at + arrow.length).trim()
    }
    out.push({ path: unquote(file), ...(from ? { from: unquote(from) } : {}), code })
  }
  return out
}

function unquote(value: string): string {
  const v = value.trim()
  if (v.startsWith('"') && v.endsWith('"')) {
    try {
      return JSON.parse(v) as string
    } catch {
      return v.slice(1, -1)
    }
  }
  return v
}

/** Changes that destroy human backlog entries: deletions and renames away. */
export function humanBacklogDestroyed(entries: StatusEntry[]): StatusEntry[] {
  return entries.filter((entry) => {
    const deleted = entry.code.includes("D")
    const fromProtected = entry.from !== undefined && isHumanBacklogPath(entry.from)
    if (deleted) return isHumanBacklogPath(entry.path) || fromProtected
    // `R` moves the entry elsewhere: from the human backlog is a loss even
    // though the destination exists under a different name.
    return entry.code.includes("R") && fromProtected && !isHumanBacklogPath(entry.path)
  })
}

/** Parse `git diff --name-status` lines (A/M/D/R100<TAB>paths...). */
export function parseNameStatus(text: string): StatusEntry[] {
  const out: StatusEntry[] = []
  for (const raw of text.split("\n")) {
    const line = raw.trim()
    if (!line) continue
    const parts = line.split("\t")
    if (parts.length < 2) continue
    const code = parts[0].trim()
    const first = unquote(parts[1])
    const second = parts[2] ? unquote(parts[2]) : undefined
    out.push(second ? { code, path: second, from: first } : { code, path: first })
  }
  return out
}

/** True when the path may be auto-committed by `finish` (roadmap metadata only). */
export function isRoadmapDocPath(file: string): boolean {
  const normalized = file.replace(/\\/g, "/")
  return ROADMAP_DOC_PATHS.some((allowed) => normalized === allowed || normalized.startsWith(allowed + "/"))
}

/**
 * Split a dirty trunk into the paths finish may commit and the ones it must refuse.
 * `committable` is the project's metadata contract (ADR-018): built-in roadmap
 * paths plus the `roadmap.metadata_paths` the project declared.
 */
export function classifyTrunkChanges(
  entries: StatusEntry[],
  committable: (file: string) => boolean = isRoadmapDocPath,
): { allowed: StatusEntry[]; blocked: StatusEntry[] } {
  const relevant = entries.filter(
    (entry) => !isHarnessStatePath(entry.path) || (entry.from !== undefined && !isHarnessStatePath(entry.from)),
  )
  return {
    allowed: relevant.filter((entry) => committable(entry.path) && (!entry.from || committable(entry.from))),
    blocked: relevant.filter((entry) => !committable(entry.path) || (entry.from !== undefined && !committable(entry.from))),
  }
}
