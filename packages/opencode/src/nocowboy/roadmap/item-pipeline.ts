//
// nocowboy_change — per-item pipeline.
//
// Before this module the roadmap conductor owned every stage transition: it
// dispatched the workers of a batch, waited for ALL of them, then reviewed the
// batch. A fast item was therefore blocked behind the slowest worker of its
// batch, and the "review the whole batch" wording read like a joint,
// integration-level review it never was — each reviewer only sees its own
// worktree.
//
// The harness now owns each item's stages independently:
//
//   worker finished -> in_review -> that item's reviewer -> review_verdict
//     APPROVED -> enqueue + merge
//     REJECTED -> resume the SAME worker with the findings
//
// The batch stays what it always was: the selection unit (depends_on readiness)
// and the concurrency width W. It is not a review barrier. The conductor gets a
// compact event per item (review ready, resumed, blocked, conflict, merged) and
// only acts on an exception — it never polls the roadmap or the worktrees.
//
// Per-item review is NOT an integration review. Cross-item protection is
// depends_on scheduling, serialized rebase/merge, the merge queue (stack
// verification + bisection), the merge gate, level-A verify and completion-audit.
// Semantic review of the combined diff is a separate ticket (1.27.0).
//
// The review budget is deterministic: one initial review plus one fix +
// re-review. A second REJECTED verdict blocks the item with the exact finding
// instead of burning a third full cycle.
//
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { markFeatureBlocked, markFeatureInReview, readRoadmapMerged } from "./archive"
import { readReviewSection, worktreeTree } from "./merge-artifact"
import { MERGED_STATUS, REVIEW_STATUS, normalizeStatus } from "./status"
import { readTaskRecord, readWorkerSession } from "./worker-session"

/** One initial review plus one fix + re-review. */
export const MAX_REVIEW_CYCLES = 2

/**
 * The features that must already be done before the per-item pipeline may run.
 *
 * Ordering is a correctness rule, not a preference: the pipeline merges an
 * approved item immediately, and a single-item `finish` after a neighbour's
 * merge would call the verdict stale (`reviewed_tree` = B0+B, rebased tree =
 * B0+A+B). The merge queue re-anchors the verdict on the verified stack, so
 * the pipeline only activates on top of it.
 */
export const PIPELINE_PREREQUISITES = ["harness-merge-queue-default", "harness-auto-merge-on-pass"] as const

export type ItemStage = "working" | "reviewing" | "merging" | "merged" | "rejected" | "blocked" | "aborted"

/** Stages that consume a provider slot. A finished worker frees its slot. */
export const IN_FLIGHT_STAGES: ReadonlySet<ItemStage> = new Set(["working", "reviewing", "merging"])

export interface ItemPipelineState {
  id: string
  stage: ItemStage
  /** REJECTED verdicts consumed. Never above MAX_REVIEW_CYCLES. */
  cycles: number
  /** The latest reviewer findings (the resume brief / the blocked reason). */
  findings: string[]
  /** The staged review this state already consumed, so it is counted once. */
  lastVerdictAt?: string
  /** The same worker is resumed by this task id on a fix cycle. */
  workerTaskID?: string
  /** A re-review resumes this reviewer instead of starting a new one. */
  reviewerTaskID?: string
  updatedAt: string
}

export interface PipelineReview {
  verdict: "APPROVED" | "REJECTED"
  /** The verdict describes the worktree's CURRENT tree. */
  current: boolean
  findings: string[]
  /** ISO timestamp of the verdict; the dedupe key for the cycle count. */
  at: string
}

export interface PipelineFacts {
  roadmapStatus?: string
  /** The item is already in the trunk (roadmap says merged/done). */
  merged?: boolean
  /** The worker task finished (completed, not interrupted). */
  workerCompleted?: boolean
  review?: PipelineReview
  /** The merge queue stopped on a conflict. */
  conflict?: { error: string; conflicts: string[] }
  workerTaskID?: string
  reviewerTaskID?: string
}

export type PipelineAction =
  | { kind: "dispatch-reviewer" }
  | { kind: "resume-worker"; findings: string[] }
  | { kind: "block"; finding: string }
  | { kind: "enqueue-merge" }
  | { kind: "none" }

export type PipelineEvent =
  | { kind: "review-ready"; id: string; at: string }
  | {
      kind: "resumed"
      id: string
      findings: string[]
      cycles: number
      workerTaskID?: string
      reviewerTaskID?: string
      at: string
    }
  | { kind: "blocked"; id: string; finding: string; at: string }
  | { kind: "merged"; id: string; at: string }
  | { kind: "conflict"; id: string; error: string; conflicts: string[]; at: string }

export interface AdvanceResult {
  state: ItemPipelineState
  action: PipelineAction
  event?: PipelineEvent
}

function findingsOf(review: { ac: Array<{ id: string; status: string; evidence: string }>; checks: Array<{ id: string; status: string; evidence: string }> }): string[] {
  return [
    ...review.ac.filter((entry) => entry.status === "fail").map((entry) => `AC ${entry.id}: ${entry.evidence}`),
    ...review.checks.filter((entry) => entry.status === "fail").map((entry) => `check ${entry.id}: ${entry.evidence}`),
  ].filter((line) => line.trim().length > 0)
}

/**
 * The deterministic stage transition for one item.
 *
 * Pure: it reads facts and previous state, never the filesystem, so the whole
 * per-item lifecycle (including the two-cycle budget) is testable with a fake
 * clock. Side effects (marking in_review, blocking, provisioning) belong to the
 * `drive` wrapper below.
 */
export function advance(input: {
  id: string
  previous?: ItemPipelineState
  facts: PipelineFacts
  at: string
}): AdvanceResult {
  const workerTaskID = input.facts.workerTaskID ?? input.previous?.workerTaskID
  const reviewerTaskID = input.facts.reviewerTaskID ?? input.previous?.reviewerTaskID
  const state: ItemPipelineState = {
    id: input.id,
    stage: input.previous?.stage ?? "working",
    cycles: input.previous?.cycles ?? 0,
    findings: [...(input.previous?.findings ?? [])],
    ...(input.previous?.lastVerdictAt ? { lastVerdictAt: input.previous.lastVerdictAt } : {}),
    ...(workerTaskID ? { workerTaskID } : {}),
    ...(reviewerTaskID ? { reviewerTaskID } : {}),
    updatedAt: input.at,
  }
  const facts = input.facts
  const status = normalizeStatus(facts.roadmapStatus)

  // Re-opening a blocked item (a human moved it back to in_progress) grants a
  // fresh review budget: the previous two cycles were for the old attempt.
  if (input.previous?.stage === "blocked" && status === "in_progress") {
    state.cycles = 0
    state.findings = []
  }

  // A merge already landed. The audit still has to accept it, but this item's
  // pipeline is finished.
  if (facts.merged || status === MERGED_STATUS || status === "done") {
    const first = state.stage !== "merged"
    state.stage = "merged"
    return { state, action: { kind: "none" }, ...(first ? { event: { kind: "merged", id: state.id, at: input.at } } : {}) }
  }

  // A stopped merge is an exception the conductor resolves inside the kept
  // worktree; the item does not advance until the queue accepts it again.
  if (facts.conflict) {
    state.stage = "merging"
    return {
      state,
      action: { kind: "none" },
      event: {
        kind: "conflict",
        id: state.id,
        error: facts.conflict.error,
        conflicts: facts.conflict.conflicts,
        at: input.at,
      },
    }
  }

  // A verdict is consumed once. The staging file keeps the old REJECTED verdict
  // while the worker fixes it, so an un-keyed read would count the same
  // rejection on every step and block a healthy item.
  const review = facts.review
  if (review && review.at !== state.lastVerdictAt) {
    state.lastVerdictAt = review.at
    if (review.verdict === "APPROVED" && review.current) {
      state.stage = "merging"
      state.findings = []
      return { state, action: { kind: "enqueue-merge" } }
    }
    if (review.verdict === "REJECTED") {
      state.cycles += 1
      state.findings = review.findings.length > 0 ? [...review.findings] : ["the reviewer rejected the item without named findings"]
      if (state.cycles >= MAX_REVIEW_CYCLES) {
        state.stage = "blocked"
        const finding = state.findings.join("\n")
        return {
          state,
          action: { kind: "block", finding },
          event: { kind: "blocked", id: state.id, finding, at: input.at },
        }
      }
      state.stage = "rejected"
      return {
        state,
        action: { kind: "resume-worker", findings: state.findings },
        event: {
          kind: "resumed",
          id: state.id,
          findings: state.findings,
          cycles: state.cycles,
          ...(state.workerTaskID ? { workerTaskID: state.workerTaskID } : {}),
          ...(state.reviewerTaskID ? { reviewerTaskID: state.reviewerTaskID } : {}),
          at: input.at,
        },
      }
    }
    // APPROVED but stale: the code moved after the reviewer read it. It must be
    // reviewed again; merging is never an option for a stale verdict.
  }

  if (status === "blocked") {
    state.stage = "blocked"
    const finding = state.findings.join("\n") || "marked blocked"
    const first = input.previous?.stage !== "blocked"
    return { state, action: { kind: "none" }, ...(first ? { event: { kind: "blocked", id: state.id, finding, at: input.at } } : {}) }
  }

  // Worker finished: the harness moves the item to the reviewer stage at once.
  if (facts.workerCompleted && status === "in_progress") {
    const first = state.stage !== "reviewing"
    state.stage = "reviewing"
    return { state, action: { kind: "dispatch-reviewer" }, ...(first ? { event: { kind: "review-ready", id: state.id, at: input.at } } : {}) }
  }

  if (status === REVIEW_STATUS) {
    // While the item is in review its stage only leaves `rejected`/`merging`
    // on a NEW fact (a fresh verdict or the merge landing). Otherwise the
    // worker's old "completed" record would flip a rejected item back to
    // "reviewing" and hide that it is waiting for its fix.
    state.stage = state.stage === "rejected" || state.stage === "merging" ? state.stage : "reviewing"
    return { state, action: { kind: "none" } }
  }
  state.stage = state.stage === "reviewing" ? "reviewing" : "working"
  return { state, action: { kind: "none" } }
}

// ── Durable state ─────────────────────────────────────────────────────────

const STATE_DIR = path.join(".nocowboy", "worktrees", ".sessions")

function safeItem(item: string): string {
  return item.replace(/[^A-Za-z0-9._-]/g, "_")
}

function statePath(root: string, id: string): string {
  return path.join(root, STATE_DIR, `${safeItem(id)}.pipeline.json`)
}

function isStage(value: unknown): value is ItemStage {
  return value === "working" || value === "reviewing" || value === "merging" || value === "merged" || value === "rejected" || value === "blocked" || value === "aborted"
}

/** The durable pipeline state of one item, or undefined when it never ran. */
export function readPipelineState(root: string, id: string): ItemPipelineState | undefined {
  try {
    const parsed = JSON.parse(readFileSync(statePath(root, id), "utf8")) as Record<string, unknown>
    if (typeof parsed.id !== "string" || !isStage(parsed.stage) || typeof parsed.updatedAt !== "string") return undefined
    const cycles = typeof parsed.cycles === "number" && Number.isFinite(parsed.cycles) ? Math.max(0, Math.trunc(parsed.cycles)) : 0
    const findings = Array.isArray(parsed.findings) ? parsed.findings.filter((line): line is string => typeof line === "string") : []
    return {
      id: parsed.id,
      stage: parsed.stage,
      cycles,
      findings,
      ...(typeof parsed.lastVerdictAt === "string" ? { lastVerdictAt: parsed.lastVerdictAt } : {}),
      ...(typeof parsed.workerTaskID === "string" ? { workerTaskID: parsed.workerTaskID } : {}),
      ...(typeof parsed.reviewerTaskID === "string" ? { reviewerTaskID: parsed.reviewerTaskID } : {}),
      updatedAt: parsed.updatedAt,
    }
  } catch {
    // A missing or half-written state file means "no record"; the driver
    // rebuilds it from the roadmap and the worktree on the next step.
    return undefined
  }
}

/** Write the state atomically; a crash never leaves a torn JSON file. */
export function writePipelineState(root: string, state: ItemPipelineState): void {
  try {
    const file = statePath(root, state.id)
    mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, `${JSON.stringify(state)}\n`, "utf8")
    renameSync(tmp, file)
  } catch {
    // Best effort: the state is a derived cache, not a source of truth.
  }
}

export function clearPipelineState(root: string, id: string): void {
  try {
    rmSync(statePath(root, id), { force: true })
  } catch {
    // Best effort, same reason as writePipelineState.
  }
}

// ── Activation gate ───────────────────────────────────────────────────────

export function pipelineReadiness(features: Array<{ id?: unknown; status?: unknown }>): {
  ready: boolean
  missing: string[]
} {
  const status = new Map<string, string | undefined>()
  for (const feature of features) {
    if (typeof feature?.id === "string") status.set(feature.id, normalizeStatus(feature.status))
  }
  const missing = PIPELINE_PREREQUISITES.filter((id) => status.get(id) !== "done")
  return { ready: missing.length === 0, missing: [...missing] }
}

/** Read the activation gate from the trunk roadmap (active + finished). */
export function readPipelineReadiness(root: string): { ready: boolean; missing: string[] } {
  const roadmap = readRoadmapMerged(root)
  if (!roadmap.data) return { ready: false, missing: [...PIPELINE_PREREQUISITES] }
  return pipelineReadiness(roadmap.data.features ?? [])
}

// ── Concurrency admission ─────────────────────────────────────────────────

/**
 * The candidates that may start now, capped by the width left after the
 * workers still running. A finished worker frees its slot; reviewers therefore
 * never push the total number of concurrent agents above W.
 */
export function admit(input: {
  width: number
  states: ItemPipelineState[]
  candidates: string[]
}): string[] {
  const width = Number.isFinite(input.width) ? Math.max(0, Math.trunc(input.width)) : 0
  const candidates = new Set(input.candidates)
  const busy = input.states.filter((state) => IN_FLIGHT_STAGES.has(state.stage) && !candidates.has(state.id)).length
  return input.candidates.slice(0, Math.max(0, width - busy))
}

// ── Events ────────────────────────────────────────────────────────────────

/**
 * The compact event block the conductor sees. A merge is only a report line
 * (it bumps the merged counter and needs no model action); review-ready tells
 * the conductor to dispatch that one reviewer now; resumed and blocked carry
 * the exact findings; a conflict names the files to resolve.
 */
export function digestPipelineEvents(events: PipelineEvent[]): { merged: string[]; text: string } {
  const merged = events.flatMap((event) => (event.kind === "merged" ? [event.id] : []))
  const lines: string[] = []
  for (const event of events) {
    if (event.kind === "merged") continue
    if (event.kind === "review-ready") {
      lines.push(`${event.id}: its worker finished. Start this item's reviewer now, in its own worktree — do not wait for the rest of the batch.`)
      continue
    }
    if (event.kind === "resumed") {
      lines.push(
        `Reviewer rejected ${event.id} (review cycle ${event.cycles}/${MAX_REVIEW_CYCLES}); nothing was merged. Resume the SAME worker${event.workerTaskID ? ` (task_id ${event.workerTaskID})` : ""} with these findings, then re-review that item${event.reviewerTaskID ? ` by resuming the same reviewer (task_id ${event.reviewerTaskID})` : ""}:`,
        ...event.findings.map((finding) => `  - ${finding}`),
      )
      continue
    }
    if (event.kind === "blocked") {
      lines.push(
        `${event.id} is BLOCKED after ${MAX_REVIEW_CYCLES} review cycles; it is not retried a third time. Do not resume the worker — the finding below is for a human. Exact finding:`,
        event.finding,
      )
      continue
    }
    lines.push(
      `Conflict in ${event.id}; the worktree was kept.`,
      ...(event.conflicts.length > 0 ? [`conflicted files: ${event.conflicts.join(", ")}`] : []),
      event.error,
      `Resolve it inside the worktree, then review and approve the item again.`,
    )
  }
  return { merged, text: lines.join("\n").trim() }
}

// ── Harness driver ────────────────────────────────────────────────────────

export interface DriveInput {
  root: string
  /** Concurrency width for the run (provider/local resource budget). */
  width: number
  /** Injected clock; tests pass a fixed date. */
  now?: Date
  /**
   * Per-item pipeline activation (ADR-026). Default true; the caller passes
   * `roadmapPipelineFromConfig` so a project opts out via `nocowboy.json`.
   */
  enabled?: boolean
  /** Start the reviewer stage (in_review). Default: markFeatureInReview. */
  beginReview?: (id: string) => { ok: boolean; error?: string } | Promise<{ ok: boolean; error?: string }>
  /** Block an item that exhausted the review budget. Default: markFeatureBlocked. */
  block?: (id: string, finding: string) => { ok: boolean; error?: string } | Promise<{ ok: boolean; error?: string }>
}

export interface DriveResult {
  /** The pipeline did not activate because a prerequisite feature is not done. */
  ready: boolean
  missing: string[]
  states: ItemPipelineState[]
  events: PipelineEvent[]
  /** Items the harness moved into the reviewer stage. */
  started: string[]
  /** Items the harness blocked after the second failed review cycle. */
  blocked: string[]
  text: string
  error?: string
}

function managedStatus(status: string | undefined): boolean {
  return status === "in_progress" || status === REVIEW_STATUS || status === "blocked" || status === MERGED_STATUS
}

/**
 * Advance every in-flight item one step, independently.
 *
 * This is the harness half of the pipeline: it reads durable facts (roadmap
 * status, worktree, worker task record, staged review verdict), applies the
 * pure transitions and performs only the two roadmap writes the harness owns —
 * `in_review` when a worker finished and `blocked` when the review budget is
 * exhausted. Nothing here polls a subagent; the conductor receives the events.
 */
export async function drive(input: DriveInput): Promise<DriveResult> {
  const now = (input.now ?? new Date()).toISOString()
  // ADR-026: activation is project config, not the roadmap's contents. `missing`
  // is kept in the result for callers but is always empty now.
  if (input.enabled === false) {
    return { ready: false, missing: [], states: [], events: [], started: [], blocked: [], text: "" }
  }
  const roadmap = readRoadmapMerged(input.root)
  if (!roadmap.data) {
    return { ready: true, missing: [], states: [], events: [], started: [], blocked: [], text: "", error: roadmap.error }
  }
  const beginReview = input.beginReview ?? ((id: string) => markFeatureInReview(input.root, id))
  const block = input.block ?? ((id: string, finding: string) => markFeatureBlocked(input.root, id, finding))

  const features = (roadmap.data.features ?? []).filter((feature) => typeof feature?.id === "string")
  const previous = new Map<string, ItemPipelineState>()
  const candidates: string[] = []
  for (const feature of features) {
    const status = normalizeStatus(feature.status)
    if (!managedStatus(status)) continue
    const state = readPipelineState(input.root, feature.id)
    if (state) previous.set(feature.id, state)
    const worktree = path.join(input.root, ".nocowboy", "worktrees", feature.id)
    // A merged row only belongs to the pipeline when it already has state: a
    // historical merge must not create per-item state or an event every run.
    if (status === MERGED_STATUS) {
      if (!state) continue
    } else if (!existsSync(worktree) && !state) {
      continue
    }
    if (status === "in_progress" && readTaskRecord(input.root, feature.id, "worker")?.state === "completed") {
      candidates.push(feature.id)
    }
  }
  // A finished worker frees its slot; reviewers are bounded by the same width.
  const admitted = new Set(admit({ width: input.width, states: [...previous.values()], candidates }))

  const states: ItemPipelineState[] = []
  const events: PipelineEvent[] = []
  const started: string[] = []
  const blocked: string[] = []
  let error: string | undefined

  for (const feature of features) {
    const id = feature.id
    const status = normalizeStatus(feature.status)
    if (!managedStatus(status)) continue
    const previousState = previous.get(id)
    const worktree = path.join(input.root, ".nocowboy", "worktrees", id)
    const hasWorktree = existsSync(worktree)
    if (status === MERGED_STATUS) {
      if (!previousState) continue
    } else if (!hasWorktree && !previousState) {
      continue
    }

    const staged = readReviewSection(input.root, id)
    // Only a verdict the driver has not consumed yet needs the (git-backed)
    // current-tree check. A consumed verdict is deduped by `at` in `advance`.
    const fresh = staged.ok && staged.section.at !== previousState?.lastVerdictAt
    const currentTree = fresh && hasWorktree ? worktreeTree(worktree) : undefined
    const review: PipelineReview | undefined = staged.ok
      ? {
          verdict: staged.section.verdict,
          current: currentTree?.ok === true && currentTree.tree === staged.section.reviewed_tree,
          findings: findingsOf(staged.section),
          at: staged.section.at,
        }
      : undefined

    const workerTaskID = readWorkerSession(input.root, id, "worker")
    const reviewerTaskID = readWorkerSession(input.root, id, "reviewer")
    const next = advance({
      id,
      ...(previousState ? { previous: previousState } : {}),
      facts: {
        roadmapStatus: status,
        workerCompleted: readTaskRecord(input.root, id, "worker")?.state === "completed",
        ...(review ? { review } : {}),
        ...(workerTaskID ? { workerTaskID } : {}),
        ...(reviewerTaskID ? { reviewerTaskID } : {}),
      },
      at: now,
    })

    // Do not move more items into review than the width budget allows in one
    // step. The rest stay where they are and are admitted on the next step.
    if (next.action.kind === "dispatch-reviewer") {
      if (!admitted.has(id)) {
        if (previousState) states.push(previousState)
        continue
      }
      const marked = await beginReview(id)
      if (!marked.ok) {
        // A review-stage rebase conflict is the same class of exception as a
        // merge conflict: the worktree is kept and the conductor resolves it.
        error ??= marked.error
        events.push({ kind: "conflict", id, error: marked.error ?? "could not enter the reviewer stage", conflicts: [], at: now })
        if (previousState) states.push(previousState)
        continue
      }
      started.push(id)
    }
    if (next.action.kind === "block") {
      const marked = await block(id, next.action.finding)
      if (!marked.ok) {
        error ??= marked.error
        if (previousState) states.push(previousState)
        continue
      }
      blocked.push(id)
    }

    states.push(next.state)
    writePipelineState(input.root, next.state)
    if (next.event) events.push(next.event)
  }

  const digest = digestPipelineEvents(events)
  return {
    ready: true,
    missing: [],
    states,
    events,
    started,
    blocked,
    text: digest.text,
    ...(error ? { error } : {}),
  }
}
