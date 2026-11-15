// The filesystem half of the inbox gate: read the two archive folders and turn
// every desync into a finding. Version rules live in `backlog-release-guard`.
//
// Dependency direction: this module imports `backlog-release-guard`, never the
// other way around.

import { readdirSync } from "node:fs"
import path from "node:path"
import { BACKLOG_ARCHIVE_DIRS, isIdeaFile } from "./backlog-scope"
import { BACKLOG_DIR, BACKLOG_WORKING_DIR, releasedTicketIssue } from "./backlog-release-guard"

export interface InboxFinding {
  feature: string
  message: string
}

export interface InboxReport {
  /** Repo-relative inbox tickets (everything the import button would read). */
  inbox: string[]
  /** Repo-relative tickets under `working/`. */
  working: string[]
  /** Everything wrong with the two folders; empty when the inbox is honest. */
  issues: InboxFinding[]
}

function ticketFiles(dir: string): string[] {
  const files: string[] = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return files
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...ticketFiles(full))
    else if (entry.isFile() && isIdeaFile(entry.name)) files.push(full)
  }
  return files.sort()
}

function relativePath(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join("/")
}

/** `working/` and `finished/` are archives, never the inbox. */
function isArchiveTop(top: string): boolean {
  return (BACKLOG_ARCHIVE_DIRS as ReadonlyArray<string>).includes(top)
}

/**
 * Read both backlog folders and report every desync:
 *   - a ticket in a release folder that already shipped (ADR-030);
 *   - a ticket in `working/` that no roadmap feature owns (moved past the button);
 *   - a ticket queued in the inbox while a copy of it sits in `working/`.
 *
 * `owned` is the set of `source` values the roadmap points at. Read-only.
 */
export function inboxReport(input: {
  root: string
  owned: ReadonlySet<string>
  authority: string | undefined
}): InboxReport {
  const { root, owned, authority } = input
  const working = ticketFiles(path.join(root, BACKLOG_WORKING_DIR)).map((file) => relativePath(root, file))
  const issues: InboxFinding[] = []
  for (const file of working) {
    if (owned.has(file)) continue
    issues.push({
      feature: "(backlog)",
      message:
        `backlog file ${file} sits in working/ but no roadmap feature points at it; ` +
        `import it with the backlog button or move it back to docs/backlog/<release>/`,
    })
  }
  const inbox: string[] = []
  for (const file of ticketFiles(path.join(root, BACKLOG_DIR))) {
    const rel = relativePath(root, file)
    const scoped = rel.slice(BACKLOG_DIR.length + 1)
    const top = scoped.includes("/") ? scoped.slice(0, scoped.indexOf("/")) : ""
    if (isArchiveTop(top)) continue
    inbox.push(rel)
    const shipped = releasedTicketIssue(rel, authority)
    if (shipped) {
      issues.push({ feature: "(backlog)", message: shipped })
      continue
    }
    const name = rel.slice(rel.lastIndexOf("/") + 1)
    const duplicate = working.find((workingPath) => workingPath.endsWith(`/${name}`))
    if (!duplicate) continue
    issues.push({
      feature: "(backlog)",
      message: `ticket ${rel} duplicates ${duplicate}; a ticket is either queued or imported, never both`,
    })
  }
  return { inbox, working, issues }
}
