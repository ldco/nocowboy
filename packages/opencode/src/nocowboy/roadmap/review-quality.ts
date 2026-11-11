// Review quality guard.
//
// A PASS is only worth the independence behind it. When a run merges twenty
// items in a few hours, nobody reads every diff; the per-item reviewer is the
// only gate, and a reviewer that learns to stamp APPROVED turns speed into a
// fiction. This module measures that risk instead of trusting it:
//
//   - every APPROVED verdict is recorded for the run, together with the domain
//     checks the changed paths required;
//   - a deterministic sample is selected for an adversarial re-review by a
//     DIFFERENT model: every Nth approval (configurable) plus EVERY item whose
//     required checks include a high-risk domain (security/data/api/infra/deps);
//   - the adversarial result is recorded only when it comes from a model that
//     differs from both the first reviewer and the author, so "second look" can
//     never be the same opinion twice;
//   - escaped defects are recorded when completion-audit (or a later run) finds a defect
//     in an item this run already accepted;
//   - the run report prints reviewer precision and the escaped share, and a
//     precision below the threshold opens a backlog ticket instead of staying
//     silent.
//
// Storage is an append-only JSONL log per run under `.nocowboy/review-quality/`
// (git-excluded, like the other harness state). Appends are the unit of
// concurrency: two reviewers finishing at the same instant never rewrite each
// other's record. A malformed line is skipped and counted, never guessed at.
//
// The module is deliberately free of provider/session code: the caller passes
// the models it actually observed, which is what makes the cross-model rule
// testable without a model registry.

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { readRoadmapMerged } from "./archive"
import { releaseDirName, versionTag } from "./backlog-import"

const REVIEW_QUALITY_VERSION = 1

/** Every Nth accepted item is sampled; the value is configurable per run. */
export const DEFAULT_SAMPLE_EVERY = 5
/** Precision (1 - confirmed/re-reviewed) below this opens a ticket. */
export const DEFAULT_PRECISION_THRESHOLD = 0.8

/**
 * Domains whose defect escapes cost more than a re-review: auth/secrets,
 * schema/migrations, public API, build/deploy and dependency changes.
 * `architect_signoff` is the required check for a public API change, so it
 * contributes the `api` risk as well.
 */
export const HIGH_RISK_DOMAINS = ["security", "data", "api", "infra", "deps"] as const
type HighRiskDomain = (typeof HIGH_RISK_DOMAINS)[number]

type SampleReason = "every-n" | "high-risk"
type EscapedSource = "audit" | "batch-review" | "later-run"
type ReviewVerdict = "APPROVED" | "REJECTED"

export interface ReviewQualitySettings {
  sampleEvery: number
  precisionThreshold: number
}

interface BaseEvent {
  version: typeof REVIEW_QUALITY_VERSION
  at: string
}

/** One recorded reviewer verdict. `sampled` is the durable sampling decision. */
interface ReviewVerdictEvent extends BaseEvent {
  kind: "verdict"
  item: string
  verdict: ReviewVerdict
  reviewer_model: string
  author_model: string
  reviewed_tree: string
  required_checks: string[]
  high_risk: string[]
  sampled: boolean
  sample_reasons: SampleReason[]
  sample_every: number
  precision_threshold: number
}

/** One adversarial re-review by a model that differs from the first reviewer. */
interface AdversarialReviewEvent extends BaseEvent {
  kind: "adversarial"
  item: string
  reviewer_model: string
  first_reviewer_model: string
  verdict: ReviewVerdict
  /** Confirmed findings the first review missed. Non-empty when REJECTED. */
  findings: string[]
}

/** A defect completion-audit or a later run found in an item this run accepted. */
interface EscapedDefectEvent extends BaseEvent {
  kind: "escaped"
  item: string
  source: EscapedSource
  finding: string
}

type ReviewQualityEvent = ReviewVerdictEvent | AdversarialReviewEvent | EscapedDefectEvent

export interface ReviewQualitySummary {
  run: string
  verdicts: number
  approved: number
  rejected: number
  /** Items whose latest verdict is APPROVED. */
  accepted: number
  acceptedItems: string[]
  /** Accepted items selected for an adversarial re-review. */
  sampled: number
  sampledItems: string[]
  /** Sampled items with no adversarial result yet. */
  pending: number
  pendingItems: string[]
  reReviewed: number
  /** Adversarial re-reviews that rejected the item (confirmed defects). */
  confirmed: number
  confirmedItems: string[]
  confirmedFindings: number
  /** Confirmed finding texts, for the ticket and the report trail. */
  confirmedTexts: string[]
  /** Distinct accepted items an audit/later run found defective. */
  escaped: number
  escapedItems: string[]
  escapedFindings: number
  /** (reReviewed - confirmed) / reReviewed; null until a re-review is recorded. */
  precision: number | null
  /** escaped / accepted; null when nothing was accepted. */
  escapedShare: number | null
  threshold: number
  belowThreshold: boolean
  /** Unreadable log lines skipped by the loader. */
  invalidLines: number
}

interface SampleDecision {
  sampled: boolean
  reasons: SampleReason[]
}

interface ReviewQualityLoad {
  events: ReviewQualityEvent[]
  invalid: number
}

type Result<T> = ({ ok: true } & T) | { ok: false; error: string }

// ── Validation ─────────────────────────────────────────────────────────────

const RUN_ID = /^[A-Za-z0-9._-]+$/

/** Run ids become file names; refuse anything that could escape the directory. */
export function safeRunId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const run = value.trim()
  if (!run || run.length > 128) return undefined
  if (!RUN_ID.test(run) || run === "." || run === "..") return undefined
  return run
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function isIso(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && Number.isFinite(Date.parse(value))
}

function isVerdict(value: unknown): value is ReviewVerdict {
  return value === "APPROVED" || value === "REJECTED"
}

function isSource(value: unknown): value is EscapedSource {
  return value === "audit" || value === "batch-review" || value === "later-run"
}

function stringList(value: unknown, limit = 64): string[] | undefined {
  if (!Array.isArray(value) || value.length > limit) return undefined
  return value.every((entry) => typeof entry === "string") ? [...value] : undefined
}

function isSampleReason(value: unknown): value is SampleReason {
  return value === "every-n" || value === "high-risk"
}

function isVerdictEvent(value: Record<string, unknown>): boolean {
  if (value.kind !== "verdict" || value.version !== REVIEW_QUALITY_VERSION) return false
  if (!nonEmpty(value.item) || !isVerdict(value.verdict)) return false
  if (!nonEmpty(value.reviewer_model) || !nonEmpty(value.author_model)) return false
  if (!nonEmpty(value.reviewed_tree) || !isIso(value.at)) return false
  if (!stringList(value.required_checks) || !stringList(value.high_risk)) return false
  if (typeof value.sampled !== "boolean") return false
  if (!Array.isArray(value.sample_reasons) || !value.sample_reasons.every(isSampleReason)) return false
  if (!Number.isInteger(value.sample_every) || (value.sample_every as number) < 1) return false
  if (typeof value.precision_threshold !== "number" || !(value.precision_threshold > 0) || value.precision_threshold > 1) return false
  return true
}

function isAdversarialEvent(value: Record<string, unknown>): boolean {
  if (value.kind !== "adversarial" || value.version !== REVIEW_QUALITY_VERSION) return false
  if (!nonEmpty(value.item) || !isVerdict(value.verdict) || !isIso(value.at)) return false
  if (!nonEmpty(value.reviewer_model) || !nonEmpty(value.first_reviewer_model)) return false
  return stringList(value.findings) !== undefined
}

function isEscapedEvent(value: Record<string, unknown>): boolean {
  if (value.kind !== "escaped" || value.version !== REVIEW_QUALITY_VERSION) return false
  if (!nonEmpty(value.item) || !nonEmpty(value.finding) || !isIso(value.at)) return false
  return isSource(value.source)
}

function parseEvent(value: unknown): ReviewQualityEvent | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (isVerdictEvent(record)) return record as unknown as ReviewVerdictEvent
  if (isAdversarialEvent(record)) return record as unknown as AdversarialReviewEvent
  if (isEscapedEvent(record)) return record as unknown as EscapedDefectEvent
  return undefined
}

// ── Pure rules ─────────────────────────────────────────────────────────────

/**
 * The high-risk domains a review must cover for these required checks.
 * `architect_signoff` becomes `api`: it is required exactly for a public API,
 * schema or dependency change, and the first two already carry a risk id.
 */
export function highRiskDomains(required: ReadonlyArray<{ id: string }>): HighRiskDomain[] {
  const ids = new Set(required.map((entry) => entry.id))
  const risk: HighRiskDomain[] = []
  for (const domain of HIGH_RISK_DOMAINS) {
    if (ids.has(domain)) risk.push(domain)
  }
  if (ids.has("architect_signoff") && !risk.includes("api")) risk.push("api")
  return risk
}

/**
 * Whether the next approval enters the sample: every Nth accepted item, or any
 * item whose required checks include a high-risk domain. Deterministic, so two
 * runs of the same plan sample the same items.
 */
export function samplingDecision(input: {
  acceptedBefore: number
  highRisk: ReadonlyArray<string>
  everyN: number
}): SampleDecision {
  const reasons: SampleReason[] = []
  if (input.highRisk.length > 0) reasons.push("high-risk")
  const everyN = Math.floor(input.everyN)
  if (everyN > 0 && (input.acceptedBefore + 1) % everyN === 0) reasons.push("every-n")
  return { sampled: reasons.length > 0, reasons }
}

/**
 * Settings from config and/or the environment. Explicit config wins; a bad
 * environment value is ignored instead of crashing a run.
 */
export function resolveReviewQualitySettings(input: {
  sample_every?: number
  precision_threshold?: number
  env?: Record<string, string | undefined>
} = {}): ReviewQualitySettings {
  const env = input.env ?? process.env
  const readInt = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined
  const readNumber = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1 ? value : undefined
  const envEvery = Number(env.NOCOWBOY_REVIEW_SAMPLE_EVERY)
  const envThreshold = Number(env.NOCOWBOY_REVIEW_PRECISION_THRESHOLD)
  return {
    sampleEvery: readInt(input.sample_every) ?? readInt(envEvery) ?? DEFAULT_SAMPLE_EVERY,
    precisionThreshold:
      readNumber(input.precision_threshold) ?? readNumber(envThreshold) ?? DEFAULT_PRECISION_THRESHOLD,
  }
}

/**
 * Items whose LATEST verdict is APPROVED, in first-verdict order. A later
 * REJECTED verdict (a fix cycle in the same run) removes the item from the
 * accepted set: the earlier approval no longer describes the work in flight.
 */
function acceptedOrder(events: readonly ReviewQualityEvent[]): string[] {
  const order: string[] = []
  const latest = new Map<string, ReviewVerdict>()
  for (const event of events) {
    if (event.kind !== "verdict") continue
    if (!latest.has(event.item)) order.push(event.item)
    latest.set(event.item, event.verdict)
  }
  return order.filter((item) => latest.get(item) === "APPROVED")
}

function latestVerdict(events: readonly ReviewQualityEvent[], item: string): ReviewVerdictEvent | undefined {
  let found: ReviewVerdictEvent | undefined
  for (const event of events) {
    if (event.kind === "verdict" && event.item === item) found = event
  }
  return found
}

function latestAdversarial(events: readonly ReviewQualityEvent[], item: string): AdversarialReviewEvent | undefined {
  let found: AdversarialReviewEvent | undefined
  for (const event of events) {
    if (event.kind === "adversarial" && event.item === item) found = event
  }
  return found
}

// ── Storage ────────────────────────────────────────────────────────────────

/** Directory, relative to the repository root, where the quality log lives. */
const QUALITY_DIR = path.join(".nocowboy", "review-quality")

export function reviewQualityPath(root: string, run: string): string {
  const safe = safeRunId(run)
  if (!safe) throw new Error(`invalid review-quality run id: ${JSON.stringify(run)}`)
  return path.join(root, QUALITY_DIR, `${safe}.jsonl`)
}

/**
 * Every run id that has a log on disk, sorted. The completion audit aggregates
 * batch-review verdicts across runs, so it needs the set of runs the storage
 * knows about instead of guessing a run id. A file whose name is not a safe run
 * id is skipped: it was not written by this module and cannot be trusted.
 */
export function listReviewQualityRuns(root: string): string[] {
  const dir = path.join(root, QUALITY_DIR)
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const runs: string[] = []
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue
    const run = safeRunId(name.slice(0, -".jsonl".length))
    if (run) runs.push(run)
  }
  return runs.sort()
}

/** Read a run's log. A missing file is an empty log; a bad line is counted. */
export function loadReviewQuality(root: string, run: string): ReviewQualityLoad {
  const file = reviewQualityPath(root, run)
  if (!existsSync(file)) return { events: [], invalid: 0 }
  let text: string
  try {
    text = readFileSync(file, "utf-8")
  } catch {
    return { events: [], invalid: 0 }
  }
  const events: ReviewQualityEvent[] = []
  let invalid = 0
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      invalid += 1
      continue
    }
    const event = parseEvent(parsed)
    if (!event) {
      invalid += 1
      continue
    }
    events.push(event)
  }
  return { events, invalid }
}

function appendEvent(root: string, run: string, event: ReviewQualityEvent): Result<{ path: string }> {
  const file = reviewQualityPath(root, run)
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    appendFileSync(file, `${JSON.stringify(event)}\n`, "utf-8")
    return { ok: true, path: file }
  } catch (error) {
    return { ok: false, error: `could not append ${path.basename(file)}: ${error instanceof Error ? error.message : String(error)}` }
  }
}

// ── Recording ──────────────────────────────────────────────────────────────

interface RecordVerdictInput {
  root: string
  run: string
  item: string
  verdict: ReviewVerdict
  reviewerModel: string
  authorModel: string
  reviewedTree: string
  requiredChecks: readonly string[]
  settings?: ReviewQualitySettings
  at?: number
}

interface RecordedVerdict {
  event: ReviewVerdictEvent
  acceptedIndex: number
  sample: SampleDecision
}

/**
 * Record one reviewer verdict and decide, durably, whether it enters the
 * adversarial sample. A REJECTED verdict is recorded but never sampled: the
 * item has not been accepted, so there is no approval to audit.
 */
export function recordReviewVerdict(input: RecordVerdictInput): Result<RecordedVerdict> {
  const run = safeRunId(input.run)
  if (!run) return { ok: false, error: `invalid review-quality run id: ${JSON.stringify(input.run)}` }
  const item = input.item.trim()
  if (!item) return { ok: false, error: "a review verdict needs a non-empty item id" }
  if (!nonEmpty(input.reviewerModel) || !nonEmpty(input.authorModel)) {
    return { ok: false, error: `"${item}" has no reviewer/author model; cross-model evidence is required` }
  }
  if (!nonEmpty(input.reviewedTree)) return { ok: false, error: `"${item}" has no reviewed tree` }
  if (input.verdict === "APPROVED" && input.reviewerModel === input.authorModel) {
    return { ok: false, error: `self-review refused: "${item}" was approved by the author's own model (${input.authorModel})` }
  }
  const requiredChecks = input.requiredChecks.filter((entry) => entry.trim().length > 0)
  if (requiredChecks.length !== input.requiredChecks.length) {
    return { ok: false, error: `"${item}" has an empty required-check id` }
  }
  const settings = input.settings ?? resolveReviewQualitySettings()
  const loaded = loadReviewQuality(input.root, run)
  const accepted = acceptedOrder(loaded.events)
  const already = accepted.includes(item)
  const highRisk = highRiskDomains(requiredChecks.map((id) => ({ id })))
  const acceptedIndex = already ? accepted.indexOf(item) + 1 : accepted.length + 1
  const sample: SampleDecision =
    input.verdict === "APPROVED" && !already
      ? samplingDecision({ acceptedBefore: accepted.length, highRisk, everyN: settings.sampleEvery })
      : { sampled: false, reasons: [] }
  const event: ReviewVerdictEvent = {
    kind: "verdict",
    version: REVIEW_QUALITY_VERSION,
    item,
    verdict: input.verdict,
    reviewer_model: input.reviewerModel,
    author_model: input.authorModel,
    reviewed_tree: input.reviewedTree,
    required_checks: [...requiredChecks],
    high_risk: [...highRisk],
    sampled: sample.sampled,
    sample_reasons: sample.reasons,
    sample_every: settings.sampleEvery,
    precision_threshold: settings.precisionThreshold,
    at: new Date(input.at ?? Date.now()).toISOString(),
  }
  const written = appendEvent(input.root, run, event)
  return written.ok ? { ok: true, event, acceptedIndex, sample } : written
}

interface RecordAdversarialInput {
  root: string
  run: string
  item: string
  reviewerModel: string
  verdict: ReviewVerdict
  findings: readonly string[]
  at?: number
}

/**
 * Record the adversarial re-review. It is refused unless the item is in the
 * sample, the re-reviewer's model differs from the first reviewer AND the
 * author, and a REJECTED verdict names at least one finding. Those are the
 * conditions under which a re-review proves anything at all.
 */
export function recordAdversarialReview(input: RecordAdversarialInput): Result<{ event: AdversarialReviewEvent }> {
  const run = safeRunId(input.run)
  if (!run) return { ok: false, error: `invalid review-quality run id: ${JSON.stringify(input.run)}` }
  const item = input.item.trim()
  if (!item) return { ok: false, error: "an adversarial re-review needs a non-empty item id" }
  if (!nonEmpty(input.reviewerModel)) return { ok: false, error: `"${item}" has no adversarial reviewer model` }
  const loaded = loadReviewQuality(input.root, run)
  const first = latestVerdict(loaded.events, item)
  if (!first) return { ok: false, error: `"${item}" has no recorded verdict in run "${run}"` }
  if (first.verdict !== "APPROVED") {
    return { ok: false, error: `"${item}" was ${first.verdict}, not accepted; there is no approval to re-review` }
  }
  if (!first.sampled) {
    return {
      ok: false,
      error: `"${item}" was not sampled for an adversarial re-review (approval #${acceptedOrder(loaded.events).indexOf(item) + 1}, every ${first.sample_every}-th, high-risk only); record it as a normal review instead`,
    }
  }
  if (input.reviewerModel === first.reviewer_model) {
    return {
      ok: false,
      error: `the adversarial re-review of "${item}" must run on a DIFFERENT model than the first reviewer (${first.reviewer_model})`,
    }
  }
  if (input.reviewerModel === first.author_model) {
    return {
      ok: false,
      error: `the adversarial re-review of "${item}" must not run on the author's model (${first.author_model})`,
    }
  }
  const findings = input.findings.map((entry) => entry.trim()).filter((entry) => entry.length > 0)
  if (input.verdict === "REJECTED" && findings.length === 0) {
    return { ok: false, error: `an adversarial REJECTED verdict for "${item}" must name the confirmed finding(s)` }
  }
  if (input.verdict === "APPROVED" && findings.length > 0) {
    return { ok: false, error: `an adversarial APPROVED verdict for "${item}" must not carry findings` }
  }
  const event: AdversarialReviewEvent = {
    kind: "adversarial",
    version: REVIEW_QUALITY_VERSION,
    item,
    reviewer_model: input.reviewerModel,
    first_reviewer_model: first.reviewer_model,
    verdict: input.verdict,
    findings: findings.slice(0, 20).map((finding) => finding.slice(0, 500)),
    at: new Date(input.at ?? Date.now()).toISOString(),
  }
  const written = appendEvent(input.root, run, event)
  return written.ok ? { ok: true, event } : written
}

interface RecordEscapedInput {
  root: string
  run: string
  item: string
  source: EscapedSource
  finding: string
  at?: number
}

/**
 * Record a defect that escaped the review: completion-audit, the batch review of a
 * later release, or a later run found it in an item this run accepted. The
 * item must have been accepted in THIS run; misfiling a defect into a run that
 * never saw the change would corrupt the precision denominator.
 */
export function recordEscapedDefect(input: RecordEscapedInput): Result<{ event: EscapedDefectEvent; duplicate: boolean }> {
  const run = safeRunId(input.run)
  if (!run) return { ok: false, error: `invalid review-quality run id: ${JSON.stringify(input.run)}` }
  const item = input.item.trim()
  if (!item) return { ok: false, error: "an escaped defect needs a non-empty item id" }
  const finding = input.finding.trim()
  if (!finding) return { ok: false, error: `the escaped defect for "${item}" needs a finding` }
  if (!isSource(input.source)) return { ok: false, error: `invalid escaped-defect source: ${String(input.source)}` }
  const loaded = loadReviewQuality(input.root, run)
  const first = latestVerdict(loaded.events, item)
  if (!first) return { ok: false, error: `"${item}" has no recorded verdict in run "${run}"` }
  if (first.verdict !== "APPROVED") {
    return { ok: false, error: `"${item}" was ${first.verdict}, not accepted; a rejection is not an escaped defect` }
  }
  const stored = finding.slice(0, 500)
  const duplicate = loaded.events.some(
    (event) => event.kind === "escaped" && event.item === item && event.source === input.source && event.finding === stored,
  )
  if (duplicate) {
    return {
      ok: true,
      event: { kind: "escaped", version: REVIEW_QUALITY_VERSION, item, source: input.source, finding: stored, at: "" },
      duplicate: true,
    }
  }
  const event: EscapedDefectEvent = {
    kind: "escaped",
    version: REVIEW_QUALITY_VERSION,
    item,
    source: input.source,
    finding: stored,
    at: new Date(input.at ?? Date.now()).toISOString(),
  }
  const written = appendEvent(input.root, run, event)
  return written.ok ? { ok: true, event, duplicate: false } : written
}

// ── Summary ────────────────────────────────────────────────────────────────

/**
 * Reviewer precision and the escaped share for one run. Precision is measured
 * only over sampled approvals that actually received a re-review; a pending
 * sample is reported, never counted as a pass.
 */
export function summarizeReviewQuality(input: {
  run: string
  events: readonly ReviewQualityEvent[]
  invalid?: number
  threshold?: number
}): ReviewQualitySummary {
  const events = input.events
  const verdictEvents = events.filter((event): event is ReviewVerdictEvent => event.kind === "verdict")
  const acceptedItems = acceptedOrder(events)
  const acceptedSet = new Set(acceptedItems)
  const sampledItems = acceptedItems.filter((item) => latestVerdict(events, item)?.sampled === true)
  let reReviewed = 0
  let confirmed = 0
  let confirmedFindings = 0
  const confirmedItems: string[] = []
  const confirmedTexts: string[] = []
  for (const item of sampledItems) {
    const review = latestAdversarial(events, item)
    if (!review) continue
    reReviewed += 1
    if (review.verdict === "REJECTED") {
      confirmed += 1
      confirmedItems.push(item)
      confirmedFindings += review.findings.length
      confirmedTexts.push(...review.findings)
    }
  }
  const escapedEvents = events.filter(
    (event): event is EscapedDefectEvent => event.kind === "escaped" && acceptedSet.has(event.item),
  )
  const escapedItems = Array.from(new Set(escapedEvents.map((event) => event.item)))
  const latestThreshold = (() => {
    for (let index = verdictEvents.length - 1; index >= 0; index -= 1) {
      const value = verdictEvents[index]?.precision_threshold
      if (typeof value === "number") return value
    }
    return DEFAULT_PRECISION_THRESHOLD
  })()
  const threshold = input.threshold ?? latestThreshold
  const precision = reReviewed === 0 ? null : (reReviewed - confirmed) / reReviewed
  return {
    run: input.run,
    verdicts: verdictEvents.length,
    approved: verdictEvents.filter((event) => event.verdict === "APPROVED").length,
    rejected: verdictEvents.filter((event) => event.verdict === "REJECTED").length,
    accepted: acceptedItems.length,
    acceptedItems,
    sampled: sampledItems.length,
    sampledItems,
    pending: sampledItems.length - reReviewed,
    pendingItems: sampledItems.filter((item) => !latestAdversarial(events, item)),
    reReviewed,
    confirmed,
    confirmedItems,
    confirmedFindings,
    confirmedTexts,
    escaped: escapedItems.length,
    escapedItems,
    escapedFindings: escapedEvents.length,
    precision,
    escapedShare: acceptedItems.length === 0 ? null : escapedItems.length / acceptedItems.length,
    threshold,
    belowThreshold: precision !== null && precision < threshold,
    invalidLines: input.invalid ?? 0,
  }
}

function percent(value: number | null): string {
  if (value === null) return "—"
  return `${(value * 100).toFixed(1)}%`
}

/** One report line for the run summary; never claims a precision it has not measured. */
export function renderReviewQuality(summary: ReviewQualitySummary): string {
  if (summary.accepted === 0) return "review quality: no APPROVED verdicts recorded for this run"
  const invalid = summary.invalidLines > 0 ? ` · ${summary.invalidLines} unreadable record line(s) ignored` : ""
  const precision =
    summary.precision === null
      ? `precision — (${summary.reReviewed}/${summary.sampled} sampled approvals re-reviewed)`
      : `precision ${percent(summary.precision)} (${summary.reReviewed - summary.confirmed}/${summary.reReviewed} re-reviewed approvals held, ${summary.confirmed} confirmed defect(s))`
  const escaped = `escaped ${summary.escaped}/${summary.accepted} accepted (${percent(summary.escapedShare)})`
  return `review quality: ${precision} · ${escaped} · sample ${summary.sampled}/${summary.accepted} (every Nth + high-risk) · pending ${summary.pending}${invalid}`
}

// ── Ticket ─────────────────────────────────────────────────────────────────

const TICKET_SLUG = "review-quality-guard"

/** The release a run's accepted items belong to, from the merged roadmap. */
function runRelease(root: string, acceptedItems: readonly string[]): { tag: string; release: string } | undefined {
  if (acceptedItems.length === 0) return undefined
  const roadmap = readRoadmapMerged(root)
  if (!roadmap.data) return undefined
  for (const item of acceptedItems) {
    const feature = (roadmap.data.features ?? []).find((entry) => entry.id === item)
    const version = feature && typeof feature.version === "string" ? versionTag(feature.version) : undefined
    if (version) return { tag: version, release: releaseDirName(version) }
  }
  return undefined
}

function ticketBody(summary: ReviewQualitySummary, tag: string): string {
  return [
    `# Review quality below threshold (${summary.run})`,
    "",
    `> Открыт автоматически review quality guard. Precision ревьюера ${percent(summary.precision)} ниже порога ${percent(summary.threshold)}.`,
    "",
    "## Контекст",
    "",
    `- Прогон: \`${summary.run}\``,
    `- APPROVED: ${summary.approved}; REJECTED: ${summary.rejected}; принято: ${summary.accepted}`,
    `- Выборка на adversarial re-review: ${summary.sampled} (${summary.sampledItems.join(", ") || "—"})`,
    `- Re-review получено: ${summary.reReviewed}; подтверждённых дефектов: ${summary.confirmed} (${summary.confirmedFindings} находок)`,
    `- Escaped defects: ${summary.escaped} из ${summary.accepted} принятых (${percent(summary.escapedShare)})`,
    ...(summary.confirmedTexts.length > 0
      ? ["", "Подтверждённые находки:", ...summary.confirmedTexts.map((finding) => `- ${finding}`)]
      : []),
    "",
    "## Что делает",
    "",
    "1. Разобрать подтверждённые находки: каждая — дефект, который per-item reviewer пропустил.",
    "2. Проверить, почему одобрение прошло: пустой AC, формальный domain check, слабое ревью.",
    "3. Усилить reviewer-контракт или выборку; не понижать порог без разбора.",
    "",
    "## Точки кода",
    "",
    "- `packages/opencode/src/nocowboy/roadmap/review-quality.ts` — выборка, журнал, precision",
    "- `packages/opencode/src/tool/review_verdict.ts` — evidence-гейт и запись вердикта",
    "- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — evidence-гейт auto-merge",
    "",
    "## AC",
    "",
    "- [ ] Подтверждённые находки разобраны, причина пропуска названа.",
    "- [ ] Гейты ревью/auto-merge усилены там, где был пропуск.",
    "- [ ] Новый прогон показывает precision не ниже порога.",
    "",
    "**Priority:** P1",
    "",
    `**Version при импорте:** ${tag}`,
    "",
  ].join("\n")
}

export interface QualityTicketResult {
  opened: boolean
  path?: string
  already?: boolean
  error?: string
}

/**
 * Open the durable backlog ticket for a run below threshold. Idempotent: the
 * file name is the run id, so a repeated audit after the same measurement
 * reports the existing record instead of creating duplicates.
 */
export function openReviewQualityTicket(input: {
  root: string
  summary: ReviewQualitySummary
  /** Release directory override (`1.27.0` or `v1.27.0`); defaults to the item version. */
  release?: string
}): QualityTicketResult {
  const summary = input.summary
  if (!summary.belowThreshold) return { opened: false }
  const resolved = input.release
    ? (() => {
        const tag = versionTag(input.release)
        return tag ? { tag, release: releaseDirName(tag) } : undefined
      })()
    : runRelease(input.root, summary.acceptedItems)
  if (!resolved) {
    return {
      opened: false,
      error: `cannot open the review-quality ticket for "${summary.run}": no release version is recorded for its accepted items; name one explicitly`,
    }
  }
  const run = safeRunId(summary.run)
  if (!run) return { opened: false, error: `invalid run id for a ticket name: ${JSON.stringify(summary.run)}` }
  const relative = path.join("docs", "backlog", resolved.release, `${TICKET_SLUG}-${run}.md`)
  const file = path.join(input.root, relative)
  if (existsSync(file)) return { opened: false, already: true, path: relative }
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, ticketBody(summary, resolved.tag), { encoding: "utf-8", flag: "wx" })
    return { opened: true, path: relative }
  } catch (error) {
    const code = (error as { code?: string } | undefined)?.code
    if (code === "EEXIST") return { opened: false, already: true, path: relative }
    return { opened: false, error: `could not write ${relative}: ${error instanceof Error ? error.message : String(error)}` }
  }
}
