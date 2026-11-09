/**
 * Production wiring for `batch-review`: source reader, prior-verdict gate and
 * durable verdict state.
 *
 * Two runs must not race: a batch whose review blocked must not be followed by
 * a different batch before the affected items are remediated. The last verdict
 * is persisted (`.nocowboy/audit/batch-review.json`), and the gate refuses a
 * new batch that leaves a blocked/unchecked item behind. Re-running the *same*
 * items is allowed — that is the remediation path, and its own review decides
 * again.
 *
 * The reader is deliberately narrow: repository-relative files only, no
 * absolute paths, no `..` escape, size-capped. The reviewer's evidence gate
 * uses it to verify that a quoted line really exists.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { performance } from "node:perf_hooks"
import {
  BATCH_REVIEW_RULE_VERSION,
  BATCH_REVIEW_STATUSES,
  analyzeInteraction,
  runBatchReview,
  type BatchReviewAgent,
  type BatchReviewBudget,
  type BatchReviewCache,
  type BatchReviewItem,
  type BatchReviewStatus,
  type BatchReviewVerdict,
} from "./index"

/** The one tracked state file. Git-excluded by its directory. */
export const BATCH_REVIEW_STATE_PATH = ".nocowboy/audit/batch-review.json"

const MAX_READ_BYTES = 512 * 1024

/** Read a batch file. Total: missing, binary or oversized → `undefined`. */
export type BatchSourceReader = (path: string) => string | undefined

function readInside(base: string, relative: string): string | undefined {
  const file = resolve(base, relative)
  if (file !== base && !file.startsWith(base + sep)) return undefined
  try {
    if (!existsSync(file)) return undefined
    const text = readFileSync(file, "utf8")
    return text.length > MAX_READ_BYTES ? text.slice(0, MAX_READ_BYTES) : text
  } catch {
    return undefined
  }
}

/**
 * Read a file the reviewer cites.
 *
 * The reviewer saw the COMBINED diff, so a quoted line may exist only in the
 * post-image of one item's branch (before the merge) or only in the trunk (a
 * line the diff removes). Every candidate is returned together: the trunk
 * first, then each batch worktree. Checking only the first readable file would
 * reject a true quote from the item that changed the path.
 */
export function createBatchSourceReader(root: string, ids: readonly string[] = []): BatchSourceReader {
  const base = resolve(root)
  const worktrees = ids.map((id) => resolve(base, ".nocowboy", "worktrees", id))
  return (path: string) => {
    const relative = path.replace(/\\/g, "/").replace(/^\.\//, "")
    if (!relative || relative.startsWith("/") || relative.split("/").includes("..")) return undefined
    const texts: string[] = []
    const inTrunk = readInside(base, relative)
    if (inTrunk !== undefined) texts.push(inTrunk)
    for (const directory of worktrees) {
      const inBranch = readInside(directory, relative)
      if (inBranch !== undefined) texts.push(inBranch)
    }
    return texts.length > 0 ? texts.join("\n") : undefined
  }
}

/** One item's last recorded batch verdict: the completion-audit evidence. */
export interface BatchReviewItemState {
  status: BatchReviewStatus
  reason: string
  batchId: string
  at: string
}

/** The durable, comparable part of a verdict. */
export interface BatchReviewState {
  version: 1
  batchId: string
  status: BatchReviewStatus
  reason: string
  /** Items the review examined. */
  reviewedItems: string[]
  /** Items a blocking finding routed to remediation. */
  blockingItems: string[]
  /**
   * Per-item verdict ledger. The top-level fields describe the LAST batch; this
   * map is what completion-audit reads, because a later batch must not erase the
   * evidence an earlier merge was reviewed. Absent in files written before the
   * ledger existed.
   */
  items?: Record<string, BatchReviewItemState>
  at: string
}

export function toBatchReviewState(verdict: BatchReviewVerdict, at: string): BatchReviewState {
  const items: Record<string, BatchReviewItemState> = {}
  for (const id of verdict.reviewedItems) {
    items[id] = {
      status: verdict.status,
      reason: verdict.reason,
      batchId: verdict.batchId,
      at,
    }
  }
  return {
    version: 1,
    batchId: verdict.batchId,
    status: verdict.status,
    reason: verdict.reason,
    reviewedItems: [...verdict.reviewedItems],
    blockingItems: [...verdict.consequence.reopen],
    items,
    at,
  }
}

export function writeBatchReviewState(root: string, state: BatchReviewState): { ok: boolean; path: string; error?: string } {
  const file = join(root, BATCH_REVIEW_STATE_PATH)
  try {
    // Keep every earlier item's verdict: the file is a ledger, not just the last
    // batch. A malformed previous file is replaced by this verdict alone — the
    // audit gate treats a missing entry as unproven, never as a pass.
    const previous = readBatchReviewState(root)
    const mergedItems = { ...(previous.ok ? previous.state?.items ?? {} : {}), ...(state.items ?? {}) }
    const body: BatchReviewState = { ...state, items: mergedItems }
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, "utf8")
    return { ok: true, path: file }
  } catch (error) {
    return { ok: false, path: file, error: error instanceof Error ? error.message : String(error) }
  }
}

export type ReadBatchReviewState =
  | { ok: true; state?: BatchReviewState }
  | { ok: false; error: string; path: string }

/** A malformed state file is a refusal, never an implicit pass. */
export function readBatchReviewState(root: string): ReadBatchReviewState {
  const file = join(root, BATCH_REVIEW_STATE_PATH)
  if (!existsSync(file)) return { ok: true }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, "utf8"))
  } catch (error) {
    return { ok: false, path: file, error: `batch-review state is unreadable: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, path: file, error: "batch-review state is not an object" }
  const record = raw as Record<string, unknown>
  if (record.version !== 1) return { ok: false, path: file, error: "batch-review state has an unknown version" }
  if (typeof record.batchId !== "string" || typeof record.reason !== "string") {
    return { ok: false, path: file, error: "batch-review state is missing batchId/reason" }
  }
  if (typeof record.status !== "string" || !(BATCH_REVIEW_STATUSES as readonly string[]).includes(record.status)) {
    return { ok: false, path: file, error: `batch-review state has an invalid status: ${String(record.status)}` }
  }
  const list = (value: unknown): string[] | undefined =>
    Array.isArray(value) && value.every((entry) => typeof entry === "string") ? (value as string[]) : undefined
  const reviewedItems = list(record.reviewedItems)
  const blockingItems = list(record.blockingItems)
  if (!reviewedItems || !blockingItems) return { ok: false, path: file, error: "batch-review state has invalid items" }
  let items: Record<string, BatchReviewItemState> | undefined
  if (record.items !== undefined) {
    if (!record.items || typeof record.items !== "object" || Array.isArray(record.items)) {
      return { ok: false, path: file, error: "batch-review state has an invalid item ledger" }
    }
    items = {}
    for (const [id, value] of Object.entries(record.items as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        return { ok: false, path: file, error: `batch-review ledger entry "${id}" is not an object` }
      }
      const entry = value as Record<string, unknown>
      if (typeof entry.status !== "string" || !(BATCH_REVIEW_STATUSES as readonly string[]).includes(entry.status)) {
        return { ok: false, path: file, error: `batch-review ledger entry "${id}" has an invalid status` }
      }
      if (typeof entry.reason !== "string" || typeof entry.batchId !== "string" || typeof entry.at !== "string") {
        return { ok: false, path: file, error: `batch-review ledger entry "${id}" is missing reason/batchId/at` }
      }
      items[id] = {
        status: entry.status as BatchReviewStatus,
        reason: entry.reason,
        batchId: entry.batchId,
        at: entry.at,
      }
    }
  }
  return {
    ok: true,
    state: {
      version: 1,
      batchId: record.batchId,
      status: record.status as BatchReviewStatus,
      reason: record.reason,
      reviewedItems,
      blockingItems,
      ...(items ? { items } : {}),
      at: typeof record.at === "string" ? record.at : "",
    },
  }
}

/** Statuses that prove a real merge was reviewed (or had nothing to review). */
const PROVEN_STATUSES: readonly BatchReviewStatus[] = ["pass", "skipped"]

export type BatchReviewPromotionGate =
  | { ok: true; state?: BatchReviewState }
  | {
      ok: false
      state: BatchReviewState
      /** Items with no acceptable verdict, with the exact reason. */
      unproven: Array<{ id: string; reason: string }>
      reason: string
    }

/**
 * Completion-audit evidence: may these merged items be promoted to done?
 *
 * A project with no batch-review state file has never used the gate; this
 * function does not invent evidence for it and returns `ok` (the deterministic
 * verifier remains its only contract). Once the file exists, every merged item
 * named here needs its own `pass` or `skipped` entry — a `blocked`/`unchecked`
 * verdict or a missing entry is unproven, and unproven never becomes done.
 *
 * The ledger is merged per item, so a later batch cannot erase an earlier
 * merge's evidence.
 */
export function batchReviewPromotionGate(root: string, ids: readonly string[]): BatchReviewPromotionGate {
  const read = readBatchReviewState(root)
  if (!read.ok) {
    // An unreadable ledger is a refusal: no id can be shown to be proven.
    return {
      ok: false,
      state: {
        version: 1,
        batchId: "",
        status: "unchecked",
        reason: read.error,
        reviewedItems: [],
        blockingItems: [],
        at: "",
      },
      unproven: ids.map((id) => ({ id, reason: read.error })),
      reason: read.error,
    }
  }
  const state = read.state
  if (!state) return { ok: true }
  const unproven: Array<{ id: string; reason: string }> = []
  for (const id of ids) {
    const entry = state.items?.[id]
    if (!entry) {
      // Legacy file (no ledger) describes only its last batch. Use it when it
      // names the item, so a run under the old format is not silently unproven.
      const last = state.reviewedItems.includes(id)
        ? { status: state.status, reason: state.reason, batchId: state.batchId, at: state.at }
        : undefined
      if (!last) {
        unproven.push({ id, reason: "no recorded batch-review verdict" })
        continue
      }
      if (!PROVEN_STATUSES.includes(last.status)) unproven.push({ id, reason: `${last.status}: ${last.reason}` })
      continue
    }
    if (!PROVEN_STATUSES.includes(entry.status)) unproven.push({ id, reason: `${entry.status}: ${entry.reason}` })
  }
  if (unproven.length === 0) return { ok: true, state }
  return {
    ok: false,
    state,
    unproven,
    reason: unproven.map((item) => `${item.id} (${item.reason})`).join("; "),
  }
}

export type PriorBatchReviewGate =
  | { ok: true; state?: BatchReviewState }
  | { ok: false; reason: string; state?: BatchReviewState }

/**
 * May a batch with `ids` be reviewed/merged at all?
 *
 *   - no prior verdict, `pass` or `skipped` → yes;
 *   - prior `blocked`                          → yes only when this batch includes
 *     every blocked item (it is the remediation run);
 *   - prior `unchecked`                        → yes only when this batch includes
 *     every item the failed review examined (re-running the same question);
 *   - unreadable state                         → no, with the file named.
 */
export function priorBatchReviewGate(root: string, ids: readonly string[]): PriorBatchReviewGate {
  const read = readBatchReviewState(root)
  if (!read.ok) return { ok: false, reason: `${read.error}; delete ${read.path} to reset the gate` }
  const state = read.state
  if (!state || state.status === "pass" || state.status === "skipped") return { ok: true, ...(state ? { state } : {}) }
  // A blocked verdict with no named item is still not a pass: fall back to the
  // items it examined, so a malformed/edited ledger cannot open the gate.
  const named =
    state.status === "blocked"
      ? state.blockingItems.length > 0
        ? state.blockingItems
        : state.reviewedItems
      : state.reviewedItems
  const missing = named.filter((id) => !ids.includes(id))
  if (missing.length === 0) return { ok: true, state }
  return {
    ok: false,
    state,
    reason: `the previous batch-review of ${state.batchId} ended ${state.status.toUpperCase()} (${state.reason}); ${missing.join(", ")} must be remediated and re-reviewed before another batch starts`,
  }
}

export interface BatchReviewGateOptions {
  root: string
  /** Agent or lazy factory; called only when the batch has an interaction surface. */
  agent: BatchReviewAgent | (() => BatchReviewAgent)
  cache?: BatchReviewCache
  /** Model identity for the cache; omitted means no cache. */
  model?: string
  budget?: Partial<BatchReviewBudget>
  version?: string
  now?: () => Date
}

export interface BatchReviewGateInput {
  items: readonly BatchReviewItem[]
  batchId?: string
  neighbors?: Readonly<Record<string, readonly string[]>>
}

/** The seam `worktree queue` passes to the merge queue before merging. */
export type BatchReviewGate = (input: BatchReviewGateInput) => Promise<BatchReviewVerdict>

/**
 * Build the production gate: prior-verdict refusal, the review itself, durable
 * state and the cache. The same function is what `task-worktree` calls before
 * a window merges, so the "next batch waits" rule and the "merge is refused"
 * rule cannot drift apart.
 */
export function createBatchReviewGate(options: BatchReviewGateOptions): BatchReviewGate {
  const now = options.now ?? (() => new Date())
  return async (input) => {
    const ids = input.items.map((item) => item.id)
    const reader = createBatchSourceReader(options.root, ids)
    const prior = priorBatchReviewGate(options.root, ids)
    if (!prior.ok) {
      const started = performance.now()
      const interaction = analyzeInteraction({ items: input.items })
      return {
        version: 1,
        batchId: input.batchId ?? ids.join("+"),
        status: "blocked",
        reason: prior.reason,
        interaction: {
          present: interaction.present,
          reasons: [...interaction.reasons],
          checked: [...interaction.checked],
          windows: interaction.surface.windows.map((window) => [...window]),
          pairs: interaction.pairs.map((pair) => ({ ...pair, reasons: [...pair.reasons] })),
          contracts: interaction.contracts,
        },
        reviewedItems: ids,
        findings: [],
        rejected: [],
        consequence: { allowMerge: false, allowNextBatch: false, reopen: [], backlog: [], hypothesis: [] },
        budget: { bytes: 0, maxBytes: 0, truncated: false, dropped: [] },
        cost: { costUsd: 0, calls: 0 },
        cache: { hit: false },
        scope: { hash: "", bytes: 0, truncated: false, dropped: [], specialists: [], uncheckedDomains: [] },
        elapsedMs: performance.now() - started,
        ruleVersion: BATCH_REVIEW_RULE_VERSION,
      }
    }
    const verdict = await runBatchReview({
      ...(input.batchId ? { batchId: input.batchId } : {}),
      items: input.items,
      ...(input.neighbors ? { neighbors: input.neighbors } : {}),
      agent: options.agent,
      readFile: reader,
      root: options.root,
      ...(options.version ? { version: options.version } : {}),
      ...(options.cache ? { cache: options.cache } : {}),
      ...(options.model ? { model: options.model } : {}),
      ...(options.budget ? { budget: options.budget } : {}),
    })
    const written = writeBatchReviewState(options.root, toBatchReviewState(verdict, now().toISOString()))
    options.cache?.save()
    if (!written.ok) {
      // The verdict already refused or allowed the merge; failing to persist is
      // reported, not hidden. A blocked verdict still blocks this run.
      return { ...verdict, reason: `${verdict.reason}; WARNING: could not persist the verdict (${written.error})` }
    }
    return verdict
  }
}
