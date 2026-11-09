/**
 * Audit triage.
 *
 * Findings must become work, but the backlog stays human-owned. This module
 * turns validated findings into a triage queue: dedupe by stable id, grouping
 * by owner, severity and confidence, suppression carrying owner, reason and an
 * expiry, and one backlog FILE per accepted finding. It never imports the
 * backlog: import is the human decision, per
 * .nocowboy/rules/backlog-human-import-only.md.
 *
 * Two invariants:
 *   - no evidence or no repro means no finding: such input is dropped here,
 *     before it can reach a ticket;
 *   - an expired suppression re-flags its finding instead of hiding it forever.
 *
 * The state file is disposable derived state like the seen store: a torn file
 * degrades to an empty queue instead of breaking a run.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  dedupeFindings,
  isAuditFinding,
  severityRank,
  type AuditFinding,
  type FindingConfidence,
  type FindingSeverity,
} from "./finding"
import { createBacklogTicket, indexExistingTickets, type TicketIndex } from "./tickets"

/** Harness state path for triage decisions (inside the ignored audit state dir). */
export const AUDIT_TRIAGE_PATH = ".nocowboy/audit/triage.json"
/** Where the full audit writes its sidecar, the default triage input. */
const AUDIT_REPORT_DIR = "docs/audit"

const TRIAGE_VERSION = 1

// ---------------------------------------------------------------------------
// State contract
// ---------------------------------------------------------------------------

/** A suppression: the finding is deferred, not fixed, until the expiry passes. */
interface SuppressionDecision {
  kind: "suppressed"
  id: string
  owner: string
  reason: string
  /** YYYY-MM-DD. Active through this day inclusive; expired the next day. */
  expires?: string
  /** ISO timestamp of the decision. */
  at: string
}

interface AcceptanceDecision {
  kind: "accepted"
  id: string
  at: string
}

interface RejectionDecision {
  kind: "rejected"
  id: string
  reason: string
  at: string
}

type TriageDecision = SuppressionDecision | AcceptanceDecision | RejectionDecision

/** What the triage state file persists. One decision per stable finding id. */
interface TriageState {
  version: number
  owners: Record<string, string>
  decisions: TriageDecision[]
}

type TriageStatus = "open" | "accepted" | "rejected" | "suppressed"

/** One finding as the triage UI sees it. */
interface TriageEntry {
  id: string
  finding: AuditFinding
  severity: FindingSeverity
  confidence: FindingConfidence
  /** Assigned owner, else the suppression owner. */
  owner?: string
  /** Grouping key: language and rule id. */
  group: string
  status: TriageStatus
  decision?: TriageDecision
  /** A suppression that expired: the finding is re-flagged and stays open. */
  expiredSuppression?: SuppressionDecision
  /** Backlog ticket already written for this id. */
  ticket?: string
}

/** A finding dropped before triage because it is not a finding yet. */
interface TriageDropped {
  id: string
  ruleId: string
  path: string
  reason: string
}

interface TriageSummary {
  total: number
  open: number
  accepted: number
  rejected: number
  suppressed: number
  /** Open entries whose suppression expired. */
  expired: number
  dropped: number
}

export interface TriageResult {
  entries: TriageEntry[]
  dropped: TriageDropped[]
  summary: TriageSummary
  /** Input findings collapsed onto an id already present in the batch. */
  duplicates: number
}

interface TriageGroup {
  owner: string
  entries: TriageEntry[]
}

interface SuppressInput {
  owner: string
  reason: string
  expires?: string
}

// ---------------------------------------------------------------------------
// Dates and validation
// ---------------------------------------------------------------------------

/** Deterministic day string (UTC) used for expiry comparisons. */
function todayString(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

/** Strict YYYY-MM-DD shape plus a real calendar day. */
export function isValidExpiry(value: string): boolean {
  if (value.length !== 10) return false
  if (value.charAt(4) !== "-" || value.charAt(7) !== "-") return false
  for (const index of [0, 1, 2, 3, 5, 6, 8, 9]) {
    const code = value.charCodeAt(index)
    if (code < 48 || code > 57) return false
  }
  const parsed = new Date(value + "T00:00:00.000Z")
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** Active through the expiry day inclusive; expired from the next day. */
function isSuppressionExpired(decision: SuppressionDecision, today: string): boolean {
  return decision.expires !== undefined && decision.expires < today
}

function isFindingId(value: string): boolean {
  if (value.startsWith("af_") === false || value.length !== 35) return false
  for (let index = 3; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    const digit = code >= 48 && code <= 57
    const lower = code >= 97 && code <= 102
    if (digit === false && lower === false) return false
  }
  return true
}

// ---------------------------------------------------------------------------
// Build the queue
// ---------------------------------------------------------------------------

/**
 * Why a finding may not be triaged. A claim without proof is not a finding:
 * an empty evidence list or a blank repro is dropped instead of ticketed.
 */
export function ineligibleReason(finding: AuditFinding): string | undefined {
  const evidence = finding.evidence.filter((item) => item.trim() !== "")
  if (evidence.length === 0) return "no evidence"
  if (finding.repro.trim() === "") return "no repro"
  return undefined
}

function compareEntries(left: TriageEntry, right: TriageEntry): number {
  const bySeverity = severityRank(right.severity) - severityRank(left.severity)
  if (bySeverity !== 0) return bySeverity
  if (left.confidence !== right.confidence) return left.confidence === "confirmed" ? -1 : 1
  const byPath = left.finding.path.localeCompare(right.finding.path)
  if (byPath !== 0) return byPath
  if (left.finding.line !== right.finding.line) return left.finding.line - right.finding.line
  return left.id.localeCompare(right.id)
}

function summarize(entries: readonly TriageEntry[], dropped: number): TriageSummary {
  const summary: TriageSummary = { total: entries.length, open: 0, accepted: 0, rejected: 0, suppressed: 0, expired: 0, dropped }
  for (const entry of entries) {
    summary[entry.status] += 1
    if (entry.expiredSuppression) summary.expired += 1
  }
  return summary
}

interface BuildTriageOptions {
  findings: readonly AuditFinding[]
  state?: Pick<TriageState, "owners" | "decisions">
  /** YYYY-MM-DD; defaults to today (UTC). */
  today?: string
  /** Ticket index used to show already-ticketed findings. */
  tickets?: TicketIndex
}

/**
 * Build the triage queue: dedupe, drop non-findings, then classify every
 * survivor from the persisted decisions. Line and evidence changes never alter
 * identity, so a re-run cannot split one defect into two rows.
 */
export function buildTriage(options: BuildTriageOptions): TriageResult {
  const today = options.today ?? todayString()
  const decisions = new Map<string, TriageDecision>()
  for (const decision of options.state?.decisions ?? []) decisions.set(decision.id, decision)
  const owners = new Map<string, string>(Object.entries(options.state?.owners ?? {}))
  const deduped = dedupeFindings(options.findings)
  const entries: TriageEntry[] = []
  const dropped: TriageDropped[] = []
  for (const finding of deduped) {
    const reason = ineligibleReason(finding)
    if (reason) {
      dropped.push({ id: finding.id, ruleId: finding.ruleId, path: finding.path, reason })
      continue
    }
    const decision = decisions.get(finding.id)
    let status: TriageStatus = "open"
    let expiredSuppression: SuppressionDecision | undefined
    if (decision?.kind === "suppressed") {
      if (isSuppressionExpired(decision, today)) expiredSuppression = decision
      else status = "suppressed"
    } else if (decision?.kind === "rejected") status = "rejected"
    else if (decision?.kind === "accepted") status = "accepted"
    const owner = owners.get(finding.id) ?? (decision?.kind === "suppressed" ? decision.owner : undefined)
    const ticket = options.tickets?.paths.get(finding.id)
    entries.push({
      id: finding.id,
      finding,
      severity: finding.severity,
      confidence: finding.confidence,
      ...(owner ? { owner } : {}),
      group: finding.language + "/" + finding.ruleId,
      status,
      ...(decision ? { decision } : {}),
      ...(expiredSuppression ? { expiredSuppression } : {}),
      ...(ticket ? { ticket } : {}),
    })
  }
  entries.sort(compareEntries)
  return {
    entries,
    dropped,
    summary: summarize(entries, dropped.length),
    duplicates: Math.max(0, options.findings.length - deduped.length),
  }
}

// ---------------------------------------------------------------------------
// State file
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function requireText(value: unknown, field: string, index: number): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("triage decision " + index + " requires a non-empty " + field)
  }
  return value.trim()
}

function parseDecision(value: unknown, index: number): TriageDecision {
  if (!isRecord(value)) throw new Error("invalid triage decision at index " + index)
  const id = value["id"]
  if (typeof id !== "string" || !isFindingId(id)) throw new Error("triage decision " + index + " has no valid finding id")
  const at = requireText(value["at"], "at", index)
  const kind = value["kind"]
  if (kind === "accepted") return { kind, id, at }
  if (kind === "rejected") {
    return { kind, id, reason: requireText(value["reason"], "reason", index), at }
  }
  if (kind === "suppressed") {
    const owner = requireText(value["owner"], "owner", index)
    const reason = requireText(value["reason"], "reason", index)
    const expires = value["expires"]
    if (expires !== undefined && (typeof expires !== "string" || !isValidExpiry(expires))) {
      throw new Error("triage decision " + index + " has an invalid expiry")
    }
    if (typeof expires === "string") return { kind, id, owner, reason, expires, at }
    return { kind, id, owner, reason, at }
  }
  throw new Error("triage decision " + index + " has an unknown kind")
}

/** Strict parser for the state contract; the store loader is forgiving. */
export function parseTriageState(json: string): TriageState {
  const data: unknown = JSON.parse(json)
  if (!isRecord(data)) throw new Error("audit triage state must be an object")
  if (data["version"] !== TRIAGE_VERSION) throw new Error("unsupported audit triage state version")
  const rawDecisions = data["decisions"]
  if (!Array.isArray(rawDecisions)) throw new Error("audit triage state requires a decisions array")
  const rawOwners = data["owners"] ?? {}
  if (!isRecord(rawOwners)) throw new Error("audit triage state owners must be an object")
  const owners: Record<string, string> = {}
  for (const [id, owner] of Object.entries(rawOwners)) {
    if (!isFindingId(id)) throw new Error("invalid triage owner key " + id)
    if (typeof owner !== "string" || owner.trim() === "") throw new Error("invalid triage owner for " + id)
    owners[id] = owner.trim()
  }
  return { version: TRIAGE_VERSION, owners, decisions: rawDecisions.map(parseDecision) }
}

/**
 * The triage decision store: one decision per stable finding id, plus explicit
 * owner assignments. Load is forgiving, save is atomic, and a malformed file
 * degrades to an empty queue.
 */
interface TriageStore {
  readonly file: string | undefined
  readonly clock: () => Date
  decisions: Map<string, TriageDecision>
  owners: Map<string, string>
  changed: boolean
}

function loadStoreFile(file: string, clock: () => Date = () => new Date()): TriageStore {
  const store: TriageStore = { file, clock, decisions: new Map(), owners: new Map(), changed: false }
  if (!existsSync(file)) return store
  try {
    const state = parseTriageState(readFileSync(file, "utf-8"))
    for (const decision of state.decisions) store.decisions.set(decision.id, decision)
    for (const [id, owner] of Object.entries(state.owners)) store.owners.set(id, owner)
  } catch {
    // Derived human state must never break a run: a torn file is an empty queue.
  }
  return store
}

function loadStore(root: string, clock: () => Date = () => new Date()): TriageStore {
  return loadStoreFile(join(root, AUDIT_TRIAGE_PATH), clock)
}

function storeSnapshot(store: TriageStore): TriageState {
  return {
    version: TRIAGE_VERSION,
    owners: Object.fromEntries(store.owners),
    decisions: [...store.decisions.values()].sort((left, right) => left.id.localeCompare(right.id)),
  }
}

function setDecision(store: TriageStore, decision: TriageDecision): void {
  store.decisions.set(decision.id, decision)
  store.changed = true
}

function assignOwner(store: TriageStore, id: string, owner: string): string | undefined {
  const value = owner.trim()
  if (value === "") return "an owner is required"
  store.owners.set(id, value)
  store.changed = true
  return undefined
}

function acceptFinding(store: TriageStore, id: string): void {
  setDecision(store, { kind: "accepted", id, at: store.clock().toISOString() })
}

function rejectFinding(store: TriageStore, id: string, reason: string): string | undefined {
  const value = reason.trim()
  if (value === "") return "a rejection reason is required"
  setDecision(store, { kind: "rejected", id, reason: value, at: store.clock().toISOString() })
  return undefined
}

function suppressFinding(store: TriageStore, id: string, input: SuppressInput): string | undefined {
  const owner = input.owner.trim()
  const reason = input.reason.trim()
  if (owner === "") return "a suppression owner is required"
  if (reason === "") return "a suppression reason is required"
  const expires = input.expires?.trim()
  if (expires !== undefined && expires !== "" && !isValidExpiry(expires)) {
    return "suppression expiry must be a real YYYY-MM-DD date"
  }
  const decision: SuppressionDecision = { kind: "suppressed", id, owner, reason, at: store.clock().toISOString() }
  if (expires !== undefined && expires !== "") decision.expires = expires
  setDecision(store, decision)
  return undefined
}

/** Drop the decision for one finding; true when one existed. */
function clearFindingDecision(store: TriageStore, id: string): boolean {
  const removed = store.decisions.delete(id)
  if (removed) store.changed = true
  return removed
}

/** Persist atomically; a no-op session writes nothing. */
function saveStore(store: TriageStore): void {
  if (!store.file || !store.changed) return
  const payload = JSON.stringify(storeSnapshot(store), null, 2) + "\n"
  mkdirSync(dirname(store.file), { recursive: true })
  const temporary = store.file + ".tmp-" + String(process.pid)
  try {
    writeFileSync(temporary, payload, "utf-8")
    renameSync(temporary, store.file)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
  store.changed = false
}

// ---------------------------------------------------------------------------
// Findings source
// ---------------------------------------------------------------------------

interface AuditFindingsSource {
  findings: AuditFinding[]
  /** Sidecar path the findings came from. */
  path?: string
  /** Non-fatal load problem: missing report, malformed entries. */
  warning?: string
}

/**
 * Load the newest audit JSON sidecar under docs/audit.
 *
 * Accepted names are `YYYY-MM-DD-project-audit.json` (agent + scan),
 * `YYYY-MM-DD-completion-audit.json` (scan + review verdicts) and the legacy
 * `YYYY-MM-DD-audit.json`. A project artifact wins for the same date: it is the
 * one that carries agent findings. Confirmed and hypothesis findings are both
 * read; triage decides what each one is allowed to become. A missing or
 * malformed artifact is a warning, not a crash: the UI must open on an empty
 * queue instead of failing.
 */
export function latestAuditFindings(root: string): AuditFindingsSource {
  const dir = join(root, AUDIT_REPORT_DIR)
  if (!existsSync(dir)) return { findings: [], warning: "no audit report directory (" + AUDIT_REPORT_DIR + ")" }
  // Higher rank wins for the same date: a project artifact carries agent
  // findings, a completion artifact is scan-only, the legacy name is last.
  const rank = (name: string): number =>
    name.endsWith("-project-audit.json") ? 3 : name.endsWith("-completion-audit.json") ? 2 : 1
  const names = readdirSync(dir)
    .filter((name) => /-audit\.json$/.test(name))
    .sort((left, right) => {
      const leftDate = left.slice(0, 10)
      const rightDate = right.slice(0, 10)
      return leftDate.localeCompare(rightDate) || rank(left) - rank(right)
    })
  const name = names.at(-1)
  if (!name) return { findings: [], warning: "no audit sidecar in " + AUDIT_REPORT_DIR }
  const path = join(dir, name)
  try {
    const data: unknown = JSON.parse(readFileSync(path, "utf-8"))
    if (!isRecord(data)) return { findings: [], path, warning: "malformed audit sidecar: " + name }
    const findings: AuditFinding[] = []
    let invalid = 0
    for (const field of ["confirmed", "hypothesis"]) {
      const list = data[field]
      if (!Array.isArray(list)) continue
      for (const item of list) {
        if (isAuditFinding(item)) findings.push(item)
        else invalid += 1
      }
    }
    if (invalid > 0) {
      return { findings, path, warning: String(invalid) + " malformed finding(s) skipped in " + name }
    }
    return { findings, path }
  } catch (error) {
    return { findings: [], path, warning: "could not read " + name + ": " + (error instanceof Error ? error.message : String(error)) }
  }
}

// ---------------------------------------------------------------------------
// Grouping and text views (shared by the CLI and the TUI)
// ---------------------------------------------------------------------------

/** Group entries by owner; unassigned findings sort last. */
export function groupTriage(entries: readonly TriageEntry[]): TriageGroup[] {
  const groups = new Map<string, TriageEntry[]>()
  for (const entry of entries) {
    const key = entry.owner ?? "unassigned"
    const list = groups.get(key)
    if (list) list.push(entry)
    else groups.set(key, [entry])
  }
  return [...groups.entries()]
    .map(([owner, items]) => ({ owner, entries: items }))
    .sort((left, right) => {
      if (left.owner === "unassigned") return 1
      if (right.owner === "unassigned") return -1
      return left.owner.localeCompare(right.owner)
    })
}

interface TriageRow {
  id: string
  title: string
  severity: FindingSeverity
  confidence: FindingConfidence
  owner: string
  status: TriageStatus
  detail: string
}

/** Flat rows for a list widget: every display field is explicit. */
function triageRows(entries: readonly TriageEntry[]): TriageRow[] {
  return entries.map((entry) => ({
    id: entry.id,
    title: entry.finding.message,
    severity: entry.severity,
    confidence: entry.confidence,
    owner: entry.owner ?? "unassigned",
    status: entry.status,
    detail: entry.finding.path + ":" + String(entry.finding.line),
  }))
}

function queueHeading(result: TriageResult): string {
  const summary = result.summary
  const parts = [
    String(summary.total) + " finding(s)",
    String(summary.open) + " open",
    String(summary.accepted) + " accepted",
    String(summary.suppressed) + " suppressed",
    String(summary.rejected) + " rejected",
  ]
  if (summary.expired > 0) parts.push(String(summary.expired) + " expired suppression re-flagged")
  if (summary.dropped > 0) parts.push(String(summary.dropped) + " dropped")
  return "audit triage: " + parts.join(", ")
}

/** Text queue, grouped by owner and sorted by severity inside each group. */
export function renderTriageScreen(result: TriageResult): string {
  const lines = [queueHeading(result)]
  if (result.entries.length === 0) lines.push("  no findings to triage")
  for (const group of groupTriage(result.entries)) {
    lines.push("")
    lines.push(group.owner + " (" + String(group.entries.length) + "):")
    for (const entry of group.entries) {
      const marker = entry.expiredSuppression ? "expired-suppression" : entry.status
      lines.push(
        "  [" + entry.severity + "] [" + entry.confidence + "] " + marker + " " + entry.finding.message,
      )
      lines.push("    " + entry.finding.path + ":" + String(entry.finding.line) + " " + entry.group)
      if (entry.ticket) lines.push("    ticket: " + entry.ticket)
    }
  }
  if (result.dropped.length > 0) {
    lines.push("")
    lines.push("dropped (" + String(result.dropped.length) + "):")
    for (const item of result.dropped) {
      lines.push("  " + item.path + " " + item.ruleId + ": " + item.reason)
    }
  }
  return lines.join("\n")
}

/** Full detail for the selected finding, evidence and repro included. */
export function renderTriageDetail(entry: TriageEntry): string {
  const lines = [
    "[" + entry.severity + "] [" + entry.confidence + "] " + entry.finding.message,
    "rule: " + entry.group,
    "location: " + entry.finding.path + ":" + String(entry.finding.line),
    "status: " + entry.status,
    "owner: " + (entry.owner ?? "unassigned"),
  ]
  if (entry.expiredSuppression) {
    const expired = entry.expiredSuppression
    lines.push(
      "expired suppression: owner " + expired.owner + ", reason " + expired.reason + ", expired " + (expired.expires ?? "unknown"),
    )
    lines.push("the finding is re-flagged: suppress it again or fix it")
  } else if (entry.decision?.kind === "suppressed") {
    const decision = entry.decision
    lines.push(
      "suppression: owner " + decision.owner + ", reason " + decision.reason + ", expires " + (decision.expires ?? "never"),
    )
  }
  if (entry.decision?.kind === "rejected") lines.push("rejected: " + entry.decision.reason)
  if (entry.ticket) lines.push("ticket: " + entry.ticket)
  lines.push("evidence:")
  for (const item of entry.finding.evidence) lines.push("  - " + item)
  lines.push("repro: " + entry.finding.repro)
  return lines.join("\n")
}

// ---------------------------------------------------------------------------
// Session: the tested service API behind the triage UI
// ---------------------------------------------------------------------------

export type TriageAction =
  | { kind: "accept" }
  | { kind: "clear" }
  | { kind: "reject"; reason: string }
  | { kind: "suppress"; owner: string; reason: string; expires?: string }
  | { kind: "assign"; owner: string }
  | { kind: "create-ticket"; owner?: string }

interface TriageActionOutcome {
  ok: boolean
  message: string
  /** Repository-relative ticket path on a successful create-ticket. */
  ticket?: string
}

interface TriageSessionOptions {
  /** Repository root. */
  root: string
  /** Explicit findings; omitted reads the newest docs/audit sidecar. */
  findings?: readonly AuditFinding[]
  /** Release tag for a created ticket (v1.27.0 or 1.27.0). */
  release?: string
  /** Clock for expiry and decision timestamps; defaults to the wall clock. */
  now?: Date
  /** State file override; defaults to .nocowboy/audit/triage.json. */
  stateFile?: string
}

function describeAction(action: TriageAction, id: string): string {
  if (action.kind === "accept") return "accepted " + id
  if (action.kind === "clear") return "cleared the decision for " + id
  if (action.kind === "reject") return "rejected " + id
  if (action.kind === "suppress") return "suppressed " + id
  if (action.kind === "assign") return "assigned " + id + " to " + action.owner
  return "ticketed " + id
}

/**
 * The triage session: one queue over a finding set plus the persisted decisions.
 * Every action is a state transition followed by an atomic save, so the TUI and
 * any future CLI share one policy instead of re-implementing it.
 */
export class TriageSession {
  readonly root: string
  readonly findings: AuditFinding[]
  readonly source: string | undefined
  readonly warning: string | undefined
  private readonly store: TriageStore
  private readonly tickets: TicketIndex
  private readonly release: string | undefined
  private readonly day: string
  private queue: TriageResult

  private constructor(
    options: TriageSessionOptions,
    findings: AuditFinding[],
    store: TriageStore,
    tickets: TicketIndex,
    source: string | undefined,
    warning: string | undefined,
  ) {
    this.root = options.root
    this.findings = findings
    this.store = store
    this.tickets = tickets
    this.release = options.release
    this.source = source
    this.warning = warning
    this.day = todayString(options.now)
    this.queue = this.compute()
  }

  static open(options: TriageSessionOptions): TriageSession {
    const loaded: AuditFindingsSource = options.findings
      ? { findings: [...options.findings] }
      : latestAuditFindings(options.root)
    const store = options.stateFile ? loadStoreFile(options.stateFile) : loadStore(options.root)
    const tickets = indexExistingTickets(options.root)
    return new TriageSession(options, loaded.findings, store, tickets, loaded.path, loaded.warning)
  }

  get entries(): TriageEntry[] {
    return this.queue.entries
  }

  get dropped(): TriageDropped[] {
    return this.queue.dropped
  }

  get summary(): TriageSummary {
    return this.queue.summary
  }

  get duplicates(): number {
    return this.queue.duplicates
  }

  groups(): TriageGroup[] {
    return groupTriage(this.queue.entries)
  }

  rows(): TriageRow[] {
    return triageRows(this.queue.entries)
  }

  entry(id: string): TriageEntry | undefined {
    return this.queue.entries.find((item) => item.id === id)
  }

  /** Apply one triage action to one finding. */
  act(id: string, action: TriageAction): TriageActionOutcome {
    const entry = this.entry(id)
    if (!entry) return { ok: false, message: "unknown finding " + id }
    if (action.kind === "create-ticket") return this.ticket(entry, action.owner)
    if (action.kind === "accept") {
      acceptFinding(this.store, id)
    } else if (action.kind === "clear") {
      if (!clearFindingDecision(this.store, id)) return { ok: false, message: "no triage decision to clear" }
    } else if (action.kind === "reject") {
      const error = rejectFinding(this.store, id, action.reason)
      if (error) return { ok: false, message: error }
    } else if (action.kind === "suppress") {
      const input: SuppressInput = { owner: action.owner, reason: action.reason }
      if (action.expires !== undefined) input.expires = action.expires
      const error = suppressFinding(this.store, id, input)
      if (error) return { ok: false, message: error }
    } else if (action.kind === "assign") {
      const error = assignOwner(this.store, id, action.owner)
      if (error) return { ok: false, message: error }
    }
    saveStore(this.store)
    this.queue = this.compute()
    return { ok: true, message: describeAction(action, id) }
  }

  private ticket(entry: TriageEntry, owner?: string): TriageActionOutcome {
    if (entry.status === "rejected") {
      return { ok: false, message: "a rejected finding cannot become a ticket; accept or clear it first" }
    }
    if (entry.confidence !== "confirmed") {
      return { ok: false, message: "hypothesis findings never become tickets; confirm it first" }
    }
    const assigned = owner ?? entry.owner
    const result = createBacklogTicket({
      root: this.root,
      finding: entry.finding,
      index: this.tickets,
      ...(this.release !== undefined ? { version: this.release } : {}),
      ...(assigned ? { owner: assigned } : {}),
    })
    if (result.duplicate) {
      const path = result.path ?? entry.ticket
      this.queue = this.compute()
      return { ok: true, message: "already ticketed" + (path ? ": " + path : ""), ...(path ? { ticket: path } : {}) }
    }
    if (!result.created || !result.path) {
      return { ok: false, message: result.warning ?? "could not create a ticket" }
    }
    this.queue = this.compute()
    return { ok: true, message: "created " + result.path, ticket: result.path }
  }

  private compute(): TriageResult {
    return buildTriage({
      findings: this.findings,
      state: storeSnapshot(this.store),
      today: this.day,
      tickets: this.tickets,
    })
  }
}
