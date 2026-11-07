/**
 * Confirmed audit findings → backlog → roadmap.
 *
 * A finding that never becomes work is noise. This module turns every
 * `confirmed` finding into one backlog document with the repro and severity the
 * report already carries, then hands the document to the existing backlog import
 * (`roadmap/backlog-import.ts`), which appends the roadmap feature and moves the
 * file into `docs/backlog/working/`.
 *
 * Deduplication is by the finding's stable id, not by title: the marker
 * `<!-- audit-finding: af_… -->` is written into the ticket and scanned in both
 * the backlog tree and the roadmap, so a re-run — even after the file moved or
 * the ticket was archived — cannot create a second ticket for the same defect.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  BACKLOG_DIR,
  importBacklog,
  releaseDirName,
  slugifyTitle,
  versionTag,
  type ImportResult,
} from "../roadmap/backlog-import"
import { isGatingFinding } from "./confidence"
import { dedupeFindings, type AuditFinding } from "./finding"

/** Marker that binds a ticket to one stable finding id. */
const AUDIT_TICKET_MARKER = "audit-finding"

interface PromoteOptions {
  root: string
  findings: readonly AuditFinding[]
  /** Release tag or folder name (`v1.23.0`, `1.23.0`); omitted writes to the inbox root. */
  version?: string
}

interface PromotedTicket {
  id: string
  title: string
  /** Repository-relative path, before the backlog import moves it. */
  path: string
}

interface PromoteResult {
  /** Confirmed findings in the input; only these may become tickets. */
  confirmed: number
  /** Hypothesis findings skipped by the confidence gate; they never become tickets. */
  hypothesis: number
  created: PromotedTicket[]
  skipped: string[]
  import?: ImportResult
  warnings: string[]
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

const MARKER_PATTERN = new RegExp(`<!--\\s*${AUDIT_TICKET_MARKER}:\\s*(af_[0-9a-f]{32})\\s*-->`, "g")

/**
 * Finding ids already represented by a ticket. The backlog tree covers the
 * inbox and `working/`/`finished/`; the roadmap covers a ticket whose file was
 * deleted by hand but whose feature survived.
 */
function collectedTicketIds(root: string): Set<string> {
  const ids = new Set<string>()
  const files: string[] = []
  walkMarkdown(join(root, BACKLOG_DIR), files)
  for (const file of files) {
    try {
      const text = readFileSync(file, "utf-8")
      for (const match of text.matchAll(MARKER_PATTERN)) if (match[1]) ids.add(match[1])
    } catch {
      // An unreadable ticket is not evidence that the finding was ticketed; the
      // next promotion attempt can still create one.
    }
  }
  for (const name of ["docs/roadmap.json", "docs/roadmap-finished.json"]) {
    const file = join(root, name)
    if (!existsSync(file)) continue
    try {
      const text = readFileSync(file, "utf-8")
      for (const match of text.matchAll(/af_[0-9a-f]{32}/g)) ids.add(match[0])
    } catch {
      // A malformed roadmap cannot confirm a ticket; the marker file still can.
    }
  }
  return ids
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

function ticketMarkdown(finding: AuditFinding, title: string): string {
  const lines = [
    `# ${title}`,
    "",
    `<!-- ${AUDIT_TICKET_MARKER}: ${finding.id} -->`,
    "",
    `- **Severity:** ${finding.severity}`,
    `- **Confidence:** ${finding.confidence}`,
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
  ]
  return lines.join("\n") + "\n"
}

/**
 * Create one backlog/roadmap ticket per confirmed finding, skipping any id that
 * already has one. Only `confirmed` findings become work: a hypothesis waits for
 * the adversarial verifier instead of consuming a roadmap slot.
 */
export function promoteConfirmedFindings(options: PromoteOptions): PromoteResult {
  const deduped = dedupeFindings(options.findings)
  const confirmed = deduped.filter(isGatingFinding)
  const hypothesis = deduped.length - confirmed.length
  const existing = collectedTicketIds(options.root)
  const created: PromotedTicket[] = []
  const skipped: string[] = []
  const warnings: string[] = []
  const tag = options.version ? versionTag(options.version) ?? options.version : undefined
  const releaseDir = tag ? releaseDirName(tag) : undefined

  for (const finding of confirmed) {
    if (existing.has(finding.id)) {
      skipped.push(finding.id)
      continue
    }
    const slug = ticketSlug(finding)
    const title = ticketTitle(finding)
    const relative = releaseDir
      ? `${BACKLOG_DIR}/${releaseDir}/${slug}.md`
      : `${BACKLOG_DIR}/${slug}.md`
    const absolute = join(options.root, relative)
    try {
      mkdirSync(dirname(absolute), { recursive: true })
      writeFileSync(absolute, ticketMarkdown(finding, title), "utf-8")
    } catch (error) {
      warnings.push(`could not write ${relative}: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    existing.add(finding.id)
    created.push({ id: finding.id, title, path: relative })
  }

  if (created.length === 0) {
    return { confirmed: confirmed.length, hypothesis, created, skipped, warnings }
  }

  const scope = releaseDir ? { kind: "dir" as const, name: releaseDir } : { kind: "files" as const }
  const imported = importBacklog(options.root, scope)
  if (!imported.ok) warnings.push(`backlog import did not add the ticket(s): ${imported.message}`)
  return { confirmed: confirmed.length, hypothesis, created, skipped, import: imported, warnings }
}

/** Text summary for the CLI. */
export function renderPromoteResult(result: PromoteResult): string {
  const lines = [
    `audit promote: ${result.confirmed} confirmed finding(s), ${result.created.length} ticket(s) created, ${result.skipped.length} already ticketed${
      result.hypothesis > 0 ? `, ${result.hypothesis} hypothesis skipped` : ""
    }`,
  ]
  for (const ticket of result.created) lines.push(`  + ${ticket.title} (${ticket.path})`)
  for (const warning of result.warnings) lines.push(`  ⚠️  ${warning}`)
  if (result.import?.ok) lines.push(`  roadmap: ${result.import.added} feature(s) added`)
  return lines.join("\n")
}
