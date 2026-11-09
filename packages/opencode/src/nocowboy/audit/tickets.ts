/** 
 * Confirmed audit findings to backlog tickets.
 *
 * A finding that never becomes work is noise. This module writes exactly one
 * backlog document per `confirmed` finding, with the repro, evidence and
 * severity the report already carries. The file lands in
 * `docs/backlog/<release>/` — the human inbox.
 *
 * It never imports the backlog: importing is the human decision
 * (`.nocowboy/rules/backlog-human-import-only.md`). No code path here touches
 * `docs/backlog/working/**` or `docs/roadmap.json`.
 *
 * Deduplication is by the stable finding id, not by title: the marker
 * `<!-- audit-finding: af_… -->` is written into the ticket and scanned in both
 * the backlog tree and the roadmap, so a re-run — even after the file moved or
 * the ticket was archived — cannot create a second ticket for the same defect.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, relative, sep } from "node:path"
import { BACKLOG_DIR, releaseDirName, slugifyTitle, versionTag } from "../roadmap/backlog-import"
import { isGatingFinding } from "./confidence"
import { dedupeFindings, type AuditFinding } from "./finding"

/** Marker that binds a ticket to one stable finding id. */
const AUDIT_TICKET_MARKER = "audit-finding"

const MARKER_PATTERN = new RegExp(`<!--\\s*${AUDIT_TICKET_MARKER}:\\s*(af_[0-9a-f]{32})\\s*-->`, "g")
const FINDING_ID_PATTERN = /af_[0-9a-f]{32}/g

/** Ticket ids already represented somewhere in the repository. */
export interface TicketIndex {
  /** Stable finding ids that already have a ticket anywhere. */
  ids: Set<string>
  /** Repository-relative ticket paths, for ids whose file still exists. */
  paths: Map<string, string>
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function walkMarkdown(dir: string, out: string[]): void {
  if (!isDirectory(dir)) return
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (isDirectory(full)) {
      walkMarkdown(full, out)
      continue
    }
    if (entry.toLowerCase().endsWith(".md")) out.push(full)
  }
}

function repoPath(root: string, absolute: string): string {
  return relative(root, absolute).split(sep).join("/")
}

/**
 * Index every ticket that already names a stable finding id. The backlog tree
 * covers the inbox, `working/` and `finished/`; the roadmap covers a ticket
 * whose file was deleted by hand but whose feature survived.
 */
export function indexExistingTickets(root: string): TicketIndex {
  const ids = new Set<string>()
  const paths = new Map<string, string>()
  const files: string[] = []
  walkMarkdown(join(root, BACKLOG_DIR), files)
  for (const file of files) {
    try {
      const text = readFileSync(file, "utf-8")
      for (const match of text.matchAll(MARKER_PATTERN)) {
        const id = match[1]
        if (!id) continue
        ids.add(id)
        if (!paths.has(id)) paths.set(id, repoPath(root, file))
      }
    } catch {
      // An unreadable ticket is not evidence that the finding was ticketed;
      // the next attempt can still create one.
    }
  }
  for (const name of ["docs/roadmap.json", "docs/roadmap-finished.json"]) {
    const file = join(root, name)
    if (!existsSync(file)) continue
    try {
      const text = readFileSync(file, "utf-8")
      for (const match of text.matchAll(FINDING_ID_PATTERN)) ids.add(match[0])
    } catch {
      // A malformed roadmap cannot confirm a ticket; a ticket file still can.
    }
  }
  return { ids, paths }
}

/** Repository-relative ticket path for a finding, or undefined when none exists. */
export function findTicketForFinding(root: string, id: string): string | undefined {
  return indexExistingTickets(root).paths.get(id)
}

function ticketSlug(finding: AuditFinding): string {
  const short = finding.id.replace(/^af_/, "").slice(0, 12)
  const base = slugifyTitle(finding.ruleId) || "audit-finding"
  return `audit-${base}-${short}`
}

function ticketTitle(finding: AuditFinding): string {
  const short = finding.id.replace(/^af_/, "").slice(0, 8)
  const message = finding.message.replace(/\s+/g, " ").trim().slice(0, 120)
  return `[audit] ${message} (${short})`
}

/** Repository-relative path the ticket for this finding will have. */
export function ticketPath(finding: AuditFinding, version?: string): string {
  const tag = version ? versionTag(version) ?? version : undefined
  const releaseDir = tag ? releaseDirName(tag) : undefined
  const slug = ticketSlug(finding)
  return releaseDir ? `${BACKLOG_DIR}/${releaseDir}/${slug}.md` : `${BACKLOG_DIR}/${slug}.md`
}

function ticketMarkdown(finding: AuditFinding, title: string, owner?: string): string {
  const lines = [
    `# ${title}`,
    "",
    `<!-- ${AUDIT_TICKET_MARKER}: ${finding.id} -->`,
    "",
    `- **Severity:** ${finding.severity}`,
    `- **Confidence:** ${finding.confidence}`,
  ]
  if (owner) lines.push(`- **Owner:** ${owner}`)
  lines.push(
    `- **Rule:** ${finding.language}/${finding.ruleId}@${finding.ruleVersion}`,
    `- **Location:** ${finding.path}:${finding.line}`,
    `- **Repro:** ${finding.repro}`,
    "",
    "## Evidence",
    "",
    ...finding.evidence.map((item) => `- ${item}`),
    "",
    "## Next step",
    "",
    "Fix the defect, then re-run `nocowboy audit full`; the finding must disappear",
    "from the ratchet comparison before this ticket is closed.",
    "",
    "Import into the roadmap is a human decision. This file is the inbox entry,",
    "not a roadmap feature.",
  )
  return lines.join("\n") + "\n"
}

export interface CreateTicketOptions {
  root: string
  finding: AuditFinding
  /** Release tag or folder name (`v1.27.0`, `1.27.0`); omitted writes to the inbox root. */
  version?: string
  /** Triage owner recorded on the ticket. */
  owner?: string
  /** Pre-built index, reused across a batch and updated after each write. */
  index?: TicketIndex
}

export interface TicketFileResult {
  /** True when this call wrote the ticket. */
  created: boolean
  /** True when the stable id already had a ticket somewhere. */
  duplicate: boolean
  /** Repository-relative path of the ticket (the existing one on a duplicate). */
  path?: string
  title?: string
  /** Non-fatal failure detail when the write did not happen. */
  warning?: string
}

/**
 * Write one backlog ticket, or report that the stable id already has one.
 *
 * This is the only file-writing path: it writes under `docs/backlog/` and
 * nowhere else. It never imports, never moves a file and never touches the
 * roadmap.
 */
export function createBacklogTicket(options: CreateTicketOptions): TicketFileResult {
  const index = options.index ?? indexExistingTickets(options.root)
  const existing = index.paths.get(options.finding.id)
  if (index.ids.has(options.finding.id)) {
    return { created: false, duplicate: true, ...(existing ? { path: existing } : {}) }
  }
  const title = ticketTitle(options.finding)
  const relativePath = ticketPath(options.finding, options.version)
  const absolute = join(options.root, relativePath)
  try {
    mkdirSync(dirname(absolute), { recursive: true })
    writeFileSync(absolute, ticketMarkdown(options.finding, title, options.owner), "utf-8")
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { created: false, duplicate: false, warning: `could not write ${relativePath}: ${reason}` }
  }
  index.ids.add(options.finding.id)
  index.paths.set(options.finding.id, relativePath)
  return { created: true, duplicate: false, path: relativePath, title }
}

interface PromoteOptions {
  root: string
  findings: readonly AuditFinding[]
  /** Release tag or folder name (`v1.27.0`, `1.27.0`); omitted writes to the inbox root. */
  version?: string
}

interface PromotedTicket {
  id: string
  title: string
  /** Repository-relative backlog path. */
  path: string
}

interface PromoteResult {
  /** Confirmed findings in the input; only these may become tickets. */
  confirmed: number
  /** Hypothesis findings skipped by the confidence gate; they never become tickets. */
  hypothesis: number
  created: PromotedTicket[]
  skipped: string[]
  warnings: string[]
}

/**
 * Create one backlog ticket per confirmed finding, skipping any id that already
 * has one. Only `confirmed` findings become work: a hypothesis waits for the
 * adversarial verifier instead of consuming a backlog slot. The files stay in
 * the inbox; importing them into the roadmap is the human decision.
 */
export function promoteConfirmedFindings(options: PromoteOptions): PromoteResult {
  const deduped = dedupeFindings(options.findings)
  const confirmed = deduped.filter(isGatingFinding)
  const hypothesis = deduped.length - confirmed.length
  const index = indexExistingTickets(options.root)
  const created: PromotedTicket[] = []
  const skipped: string[] = []
  const warnings: string[] = []

  for (const finding of confirmed) {
    const ticket = createBacklogTicket({
      root: options.root,
      finding,
      index,
      ...(options.version ? { version: options.version } : {}),
    })
    if (ticket.duplicate) {
      skipped.push(finding.id)
      continue
    }
    if (!ticket.created || !ticket.path || !ticket.title) {
      warnings.push(ticket.warning ?? `could not create a ticket for ${finding.id}`)
      continue
    }
    created.push({ id: finding.id, title: ticket.title, path: ticket.path })
  }

  return { confirmed: confirmed.length, hypothesis, created, skipped, warnings }
}

/** Text summary for the CLI. */
export function renderPromoteResult(result: PromoteResult): string {
  const lines = [
    `audit promote: ${result.confirmed} confirmed finding(s), ${result.created.length} ticket(s) created, ${result.skipped.length} already ticketed${
      result.hypothesis > 0 ? `, ${result.hypothesis} hypothesis skipped` : ""
    }`,
  ]
  for (const ticket of result.created) lines.push(`  + ${ticket.title} (${ticket.path})`)
  for (const warning of result.warnings) lines.push(`  warning: ${warning}`)
  lines.push("  backlog: files only — import into the roadmap is a human decision")
  return lines.join("\n")
}
