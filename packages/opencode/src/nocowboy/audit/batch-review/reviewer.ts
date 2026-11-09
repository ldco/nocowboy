/**
 * Batch-reviewer claims: validation, the verdict, and its consequence.
 *
 * A claim arrives as untrusted JSON. Before it becomes a batch finding it must
 * prove it is locatable: a repo-relative file, a 1-based line, the exact quote
 * from that line, the reasoning that ties two items together, the items it
 * affects and a confidence. A claim missing any of those is rejected with every
 * problem named — the reviewer is never allowed to "notice something" without
 * evidence.
 *
 * Only a `confirmed` finding with blocking severity may hold a merge. A
 * hypothesis stays visible and never blocks, and never becomes a ticket.
 */

import { createHash } from "node:crypto"
import { createFinding, type AuditFinding, type FindingSeverity } from "../finding"
import { isGatingFinding } from "../confidence"
import { fileLanguage } from "../languages/detect"
import { createBacklogTicket, indexExistingTickets, ticketPath, type TicketIndex } from "../tickets"
import { CONTRACT_KINDS, type ContractKind } from "./contracts"
import type { BatchReviewDomain } from "./scope"

export const BATCH_REVIEW_RULE_VERSION = "1.0.0"

export const BATCH_REVIEW_STATUSES = ["pass", "blocked", "skipped", "unchecked"] as const
export type BatchReviewStatus = (typeof BATCH_REVIEW_STATUSES)[number]

const BLOCKING_SEVERITIES: readonly FindingSeverity[] = ["error", "critical"]
const SEVERITIES: readonly FindingSeverity[] = ["info", "warning", "error", "critical"]
const CONFIDENCES = ["confirmed", "hypothesis"] as const
const CLAIM_KINDS: readonly string[] = [...CONTRACT_KINDS, "interaction"]

export interface BatchReviewFinding {
  /** Stable finding id (`af_…`), the same contract the rest of the audit uses. */
  id: string
  /** Contract the finding is about; `interaction` for a general cross-item defect. */
  contract: ContractKind | "interaction"
  severity: FindingSeverity
  confidence: "confirmed" | "hypothesis"
  path: string
  line: number
  /** The exact single line the finding quotes. */
  quote: string
  reasoning: string
  repro: string
  evidence: string[]
  /** Batch items this finding routes to; never empty. */
  affectedItems: string[]
  /** True only for a confirmed finding with error/critical severity. */
  blocking: boolean
  message: string
  /** Specialist domain that reported the finding, when a specialist did. */
  specialist?: BatchReviewDomain
}

export interface BatchClaimRejection {
  claim: unknown
  problems: string[]
}

export interface ValidateBatchClaimContext {
  /** Batch item ids a finding may affect. */
  itemIds: readonly string[]
  /** Files the reviewer may cite (changed files plus contracts). */
  files: ReadonlySet<string>
  /** Optional file reader: when present, the quote must exist in the file. */
  readFile?: (path: string) => string | undefined
}

type BatchClaimResult = { ok: true; finding: BatchReviewFinding } | { ok: false; problems: string[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}

function posix(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "")
}

function quotePresent(source: string | undefined, quote: string): boolean {
  if (source === undefined) return true
  const target = quote.replace(/\s+/g, " ").trim()
  if (!target) return false
  return source
    .split(/\r?\n/)
    .some((line) => line.replace(/\s+/g, " ").includes(target))
}

/**
 * Validate one untrusted batch claim. Problems are collected instead of thrown,
 * so one malformed claim cannot discard the rest of the reviewer's answer.
 *
 * A `confirmed` claim whose quote does not occur in the cited file is rejected:
 * a fabricated quote is exactly the failure mode this gate exists to stop.
 */
export function validateBatchClaim(value: unknown, context: ValidateBatchClaimContext): BatchClaimResult {
  const problems: string[] = []
  if (!isRecord(value)) return { ok: false, problems: ["claim must be an object"] }

  const rawFile = text(value.file)
  const file = rawFile ? posix(rawFile) : undefined
  if (!file) problems.push("file is missing (a finding needs file:line)")
  else if (!context.files.has(file)) problems.push(`file ${file} is not part of the batch's interaction surface`)

  const line =
    typeof value.line === "number" && Number.isInteger(value.line) && value.line >= 1 ? value.line : undefined
  if (line === undefined) problems.push("line is missing or invalid (a finding needs file:line, 1-based)")

  const quote = text(value.quote)
  if (!quote) problems.push("quote is missing (evidence must contain the exact line)")
  else if (quote.includes("\n")) problems.push("quote must be a single line")
  else if (file && context.readFile && !quotePresent(context.readFile(file), quote)) {
    problems.push(`quote not found in ${file}: the evidence must be copied from the file`)
  }

  const reasoning = text(value.reasoning)
  if (!reasoning) problems.push("reasoning is missing (why do the items conflict?)")
  const message = text(value.claim) ?? reasoning
  if (!message) problems.push("message is missing")

  const confidence = text(value.confidence)
  if (!confidence || !(CONFIDENCES as readonly string[]).includes(confidence)) {
    problems.push(`confidence must be one of ${CONFIDENCES.join(", ")}`)
  }

  const severity = text(value.severity) ?? "warning"
  if (!(SEVERITIES as readonly string[]).includes(severity)) {
    problems.push(`severity must be one of ${SEVERITIES.join(", ")}`)
  }

  const rawItems = value.affectedItems
  const affectedItems: string[] = []
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    problems.push("affectedItems is missing or empty (a cross-item finding must name the items)")
  } else {
    for (const item of rawItems) {
      const id = text(item)
      if (!id) {
        problems.push("affectedItems must contain non-empty item ids")
        continue
      }
      if (!context.itemIds.includes(id)) problems.push(`affectedItems names ${id}, which is not in this batch`)
      else if (!affectedItems.includes(id)) affectedItems.push(id)
    }
  }

  const rawContract = text(value.contract)
  const contract = rawContract && CLAIM_KINDS.includes(rawContract) ? (rawContract as ContractKind | "interaction") : "interaction"
  if (rawContract && !CLAIM_KINDS.includes(rawContract)) {
    problems.push(`contract must be one of ${CLAIM_KINDS.join(", ")}`)
  }

  const repro = text(value.repro) ?? "re-run the batch review (nocowboy worktree queue) on the same stack"

  if (!file || line === undefined || !quote || !reasoning || !message || !confidence || affectedItems.length === 0) {
    return { ok: false, problems }
  }
  if (problems.length > 0) return { ok: false, problems }

  const findingSeverity = severity as FindingSeverity
  const findingConfidence = confidence as "confirmed" | "hypothesis"
  const language = fileLanguage(file)?.language ?? "unknown"
  const symbol = `batch:${createHash("sha256").update(`${quote}\u0000${reasoning}`).digest("hex").slice(0, 12)}`
  const auditFinding = createFinding({
    language,
    ruleId: `batch-review/${contract}`,
    ruleVersion: BATCH_REVIEW_RULE_VERSION,
    severity: findingSeverity,
    confidence: findingConfidence,
    detector: "semantic",
    path: file,
    line,
    evidence: [
      `${file}:${line}: ${quote}`,
      `reasoning: ${reasoning}`,
      `affected: ${affectedItems.join(", ")}`,
      ...(repro ? [`repro: ${repro}`] : []),
    ],
    repro,
    message,
    symbol,
  })

  return {
    ok: true,
    finding: {
      id: auditFinding.id,
      contract,
      severity: findingSeverity,
      confidence: findingConfidence,
      path: file,
      line,
      quote,
      reasoning,
      repro,
      evidence: auditFinding.evidence,
      affectedItems,
      blocking: findingConfidence === "confirmed" && BLOCKING_SEVERITIES.includes(findingSeverity),
      message,
    },
  }
}

/** Validate a reviewer answer (`{ findings: [...] }` or a bare array). */
export function validateBatchClaims(
  output: unknown,
  context: ValidateBatchClaimContext,
): { findings: BatchReviewFinding[]; rejected: BatchClaimRejection[] } {
  const claims = Array.isArray(output)
    ? output
    : isRecord(output) && Array.isArray(output.findings)
      ? (output.findings as unknown[])
      : undefined
  if (!claims) {
    return {
      findings: [],
      rejected: [{ claim: output, problems: ['answer must be a JSON array or an object with a "findings" array'] }],
    }
  }
  const findings: BatchReviewFinding[] = []
  const rejected: BatchClaimRejection[] = []
  for (const claim of claims) {
    const result = validateBatchClaim(claim, context)
    if (result.ok) findings.push(result.finding)
    else rejected.push({ claim, problems: result.problems })
  }
  return { findings, rejected }
}

/** The finding in the shared audit shape, for backlog routing and dedupe. */
export function toAuditFinding(finding: BatchReviewFinding): AuditFinding {
  const language = fileLanguage(finding.path)?.language ?? "unknown"
  return createFinding({
    language,
    ruleId: `batch-review/${finding.contract}`,
    ruleVersion: BATCH_REVIEW_RULE_VERSION,
    severity: finding.severity,
    confidence: finding.confidence,
    detector: "semantic",
    path: finding.path,
    line: finding.line,
    evidence: finding.evidence,
    repro: finding.repro,
    message: finding.message,
    symbol: `batch:${createHash("sha256").update(`${finding.quote}\u0000${finding.reasoning}`).digest("hex").slice(0, 12)}`,
  })
}

export interface BatchReviewBacklogTicket {
  findingId: string
  path?: string
  created: boolean
  duplicate: boolean
  warning?: string
}

export interface BatchReviewConsequence {
  /** May the merge that follows proceed? */
  allowMerge: boolean
  /** May the next batch start? */
  allowNextBatch: boolean
  /** Items to re-open / remediate (blocking findings only). */
  reopen: string[]
  /** Non-blocking confirmed findings routed to the backlog inbox. */
  backlog: BatchReviewBacklogTicket[]
  /** Hypothesis findings: visible, never work. */
  hypothesis: string[]
}

export interface RouteConsequenceOptions {
  status: BatchReviewStatus
  findings: readonly BatchReviewFinding[]
  /** When set, non-blocking confirmed findings become backlog inbox tickets. */
  root?: string
  version?: string
  index?: TicketIndex
}

/**
 * Turn a verdict into its consequence.
 *
 *   blocked   → merge and next batch refused; affected items re-open;
 *   unchecked → both refused; nothing was proven, so nothing may pass;
 *   skipped   → both allowed (there was no interaction surface to review);
 *   pass      → both allowed; non-blocking confirmed findings go to the backlog.
 *
 * Code is never edited here: the consequence is a set of item ids and ticket
 * files. The harness routes them; a human or the conductor does the fix.
 */
export function routeConsequence(options: RouteConsequenceOptions): BatchReviewConsequence {
  const findings = options.findings
  const blocking = findings.filter((finding) => finding.blocking)
  const reopen = [...new Set(blocking.flatMap((finding) => finding.affectedItems))].sort()
  const hypothesis = findings.filter((finding) => finding.confidence === "hypothesis").map((finding) => finding.id)
  if (options.status === "blocked") {
    return { allowMerge: false, allowNextBatch: false, reopen, backlog: [], hypothesis }
  }
  if (options.status === "unchecked") {
    return { allowMerge: false, allowNextBatch: false, reopen: [], backlog: [], hypothesis }
  }
  const backlog: BatchReviewBacklogTicket[] = []
  if (options.root) {
    const index = options.index ?? indexExistingTickets(options.root)
    for (const finding of findings) {
      if (finding.blocking) continue
      const auditFinding = toAuditFinding(finding)
      if (!isGatingFinding(auditFinding)) continue
      const written = createBacklogTicket({
        root: options.root,
        finding: auditFinding,
        ...(options.version ? { version: options.version } : {}),
        index,
      })
      backlog.push({
        findingId: finding.id,
        ...(written.path ? { path: written.path } : {}),
        created: written.created,
        duplicate: written.duplicate,
        ...(written.warning ? { warning: written.warning } : {}),
      })
    }
  } else {
    for (const finding of findings) {
      if (finding.blocking) continue
      const auditFinding = toAuditFinding(finding)
      if (!isGatingFinding(auditFinding)) continue
      backlog.push({
        findingId: finding.id,
        path: ticketPath(auditFinding, options.version),
        created: false,
        duplicate: false,
      })
    }
  }
  return { allowMerge: true, allowNextBatch: true, reopen: [], backlog, hypothesis }
}
