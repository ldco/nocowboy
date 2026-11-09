/**
 * Batch integration review (`batch-review`).
 *
 * Item-review sees one item; `merge-gate` is 0 LLM and checks mechanics. Neither
 * can see that two independently correct items break each other through a
 * shared contract. This module is the LLM pass over the *combined* diff of a
 * batch, bounded to its interaction surface.
 *
 * Pipeline:
 *
 *   1. interaction surface — shared file, shared one-hop neighbour, shared
 *      contract (type/route/schema/i18n/permission/config/event) and declared
 *      `depends_on`. No signal → `skipped` with the recorded reason
 *      `no interaction surface` and **zero LLM calls**;
 *   2. combined diff — the items' own diffs + AC/verify + their item-review
 *      findings + the contracts more than one item changed, all inside an
 *      explicit byte budget;
 *   3. one read-only reviewer plus at most two domain specialists, selected
 *      from the changed contract kinds; the agent is injected (production uses
 *      a different model than the worker/reviewer);
 *   4. evidence gate — a claim without `file:line`, the exact quote, reasoning
 *      and `affectedItems[]` is rejected, never reported;
 *   5. consequence — a confirmed blocking finding refuses the merge and the
 *      next batch, re-opens the affected items, and routes non-blocking
 *      confirmed findings to the backlog inbox. Code is never edited here.
 *
 * Caching is keyed by `hash(combined diff + contracts)` plus the model, so the
 * same batch costs nothing twice.
 */

import { performance } from "node:perf_hooks"
import { batchReviewCacheKey, type BatchCachedAnswer, type BatchReviewCache } from "./cache"
import type { ContractOverlap } from "./contracts"
import { analyzeInteraction, NO_INTERACTION_REASON, type BatchInteraction, type BatchInteractionItem } from "./interaction"
import {
  BATCH_REVIEW_RULE_VERSION,
  routeConsequence,
  validateBatchClaims,
  type BatchClaimRejection,
  type BatchReviewBacklogTicket,
  type BatchReviewConsequence,
  type BatchReviewFinding,
  type BatchReviewStatus,
} from "./reviewer"
import {
  DEFAULT_BATCH_REVIEW_BUDGET,
  buildReviewScope,
  renderBatchReviewPrompt,
  type BatchReviewBudget,
  type BatchReviewDomain,
  type BatchReviewItem,
  type BatchReviewScope,
} from "./scope"

export { BATCH_REVIEW_CACHE_PATH, batchReviewCacheKey, createMemoryBatchReviewCache, openBatchReviewCache } from "./cache"
export type { BatchCachedAnswer, BatchReviewCache } from "./cache"
export {
  CONTRACT_KINDS,
  CONTRACT_KIND_LABELS,
  contractOverlaps,
  dedupeContracts,
  extractContracts,
  extractContractsFromDiff,
  splitUnifiedDiff,
  type ContractEntry,
  type ContractKind,
  type ContractOverlap,
} from "./contracts"
export {
  analyzeInteraction,
  INTERACTION_SIGNALS,
  NO_INTERACTION_REASON,
  type BatchInteraction,
  type BatchInteractionItem,
} from "./interaction"
export {
  BATCH_REVIEW_RULE_VERSION,
  BATCH_REVIEW_STATUSES,
  routeConsequence,
  validateBatchClaim,
  validateBatchClaims,
  toAuditFinding,
  type BatchClaimRejection,
  type BatchReviewBacklogTicket,
  type BatchReviewConsequence,
  type BatchReviewFinding,
  type BatchReviewStatus,
} from "./reviewer"
export {
  BATCH_REVIEW_DOMAINS,
  BATCH_REVIEWER_ROLE,
  DEFAULT_BATCH_REVIEW_BUDGET,
  buildReviewScope,
  renderBatchReviewPrompt,
  selectSpecialists,
  type BatchItemFinding,
  type BatchReviewBudget,
  type BatchReviewDomain,
  type BatchReviewItem,
  type BatchReviewScope,
} from "./scope"

export class BatchReviewError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "BatchReviewError"
  }
}

export interface BatchReviewAgentRequest {
  /** `reviewer` for the batch reviewer, or the specialist domain. */
  role: "reviewer" | BatchReviewDomain
  /** Stable subsystem identity for transports and logs. */
  label: string
  batchId: string
  prompt: string
  scope: BatchReviewScope
}

/** Cost and call totals the production agent reports. */
export interface BatchReviewAgentUsage {
  costUsd: number
  calls: number
  tokens?: number
  model?: string
}

/**
 * The seam the engine plugs into. Production supplies a model session that runs
 * on a different model than the worker/reviewer; tests supply a deterministic
 * fake. No provider is imported by the orchestration.
 */
export interface BatchReviewAgent {
  analyze(request: BatchReviewAgentRequest): Promise<unknown>
  usage?(): BatchReviewAgentUsage
}

export interface BatchReviewOptions {
  /** Batch identity; defaults to the item ids joined with `+`. */
  batchId?: string
  items: readonly BatchReviewItem[]
  /** One-hop import neighbours, from `roadmap/touch-map.importNeighbors`. */
  neighbors?: Readonly<Record<string, readonly string[]>>
  /** Agent or a lazy factory; the factory is called only when the LLM is needed. */
  agent?: BatchReviewAgent | (() => BatchReviewAgent)
  cache?: BatchReviewCache
  /**
   * Model identity the answers are attributable to. Required together with
   * `cache`: an unattributed answer cannot be replayed safely.
   */
  model?: string
  budget?: Partial<BatchReviewBudget>
  /** Project root; when set, non-blocking confirmed findings become backlog tickets. */
  root?: string
  /** Release tag for the backlog folder (`v1.27.0`). */
  version?: string
  /** Injected file reader for quote verification (tests supply a map). */
  readFile?: (path: string) => string | undefined
}

export interface BatchReviewVerdict {
  version: 1
  batchId: string
  status: BatchReviewStatus
  /** Always non-empty. `no interaction surface` is the recorded skip reason. */
  reason: string
  interaction: {
    present: boolean
    reasons: string[]
    checked: string[]
    windows: string[][]
    pairs: Array<{ a: string; b: string; reasons: string[] }>
    contracts: ContractOverlap[]
  }
  reviewedItems: string[]
  findings: BatchReviewFinding[]
  rejected: BatchClaimRejection[]
  consequence: BatchReviewConsequence
  budget: {
    bytes: number
    maxBytes: number
    truncated: boolean
    dropped: string[]
  }
  cost: BatchReviewAgentUsage
  cache: { key?: string; hit: boolean }
  scope: {
    hash: string
    bytes: number
    truncated: boolean
    dropped: string[]
    specialists: BatchReviewDomain[]
    uncheckedDomains: BatchReviewDomain[]
  }
  elapsedMs: number
  ruleVersion: string
}

function normalizeItems(items: readonly BatchReviewItem[]): BatchReviewItem[] {
  const seen = new Set<string>()
  const out: BatchReviewItem[] = []
  for (const item of items) {
    const id = item.id.trim()
    if (!id) throw new BatchReviewError("batch-review: every item needs an id")
    if (seen.has(id)) throw new BatchReviewError(`batch-review: duplicate item "${id}"`)
    seen.add(id)
    out.push({ ...item, id })
  }
  return out
}

function interactionItems(items: readonly BatchReviewItem[]): BatchInteractionItem[] {
  return items.map((item) => ({
    id: item.id,
    changed: item.changed,
    ...(item.declared ? { declared: item.declared } : {}),
    ...(item.dependsOn ? { dependsOn: item.dependsOn } : {}),
    ...(item.contracts ? { contracts: item.contracts } : {}),
  }))
}

function evidenceFiles(items: readonly BatchReviewItem[], contracts: readonly ContractOverlap[]): Set<string> {
  const files = new Set<string>()
  for (const item of items) for (const path of item.changed) files.add(path)
  for (const overlap of contracts) for (const entry of overlap.items) files.add(entry.path)
  return files
}

function emptyInteraction(reasons: string[], checked: string[], items: readonly BatchReviewItem[]): BatchReviewVerdict["interaction"] {
  return {
    present: false,
    reasons,
    checked,
    windows: items.map((item) => [item.id]),
    pairs: [],
    contracts: [],
  }
}

function baseVerdict(input: {
  batchId: string
  items: readonly BatchReviewItem[]
  interaction: BatchInteraction
  status: BatchReviewStatus
  reason: string
  scope?: BatchReviewScope
  budget?: BatchReviewBudget
}): BatchReviewVerdict {
  return {
    version: 1,
    batchId: input.batchId,
    status: input.status,
    reason: input.reason,
    interaction: {
      present: input.interaction.present,
      reasons: [...input.interaction.reasons],
      checked: [...input.interaction.checked],
      windows: input.interaction.surface.windows.map((window) => [...window]),
      pairs: input.interaction.pairs.map((pair) => ({ ...pair, reasons: [...pair.reasons] })),
      contracts: input.interaction.contracts.map((overlap) => ({ ...overlap, items: overlap.items.map((entry) => ({ ...entry })) })),
    },
    reviewedItems: input.items.map((item) => item.id),
    findings: [],
    rejected: [],
    consequence: { allowMerge: false, allowNextBatch: false, reopen: [], backlog: [], hypothesis: [] },
    budget: {
      bytes: input.scope?.bytes ?? 0,
      maxBytes: input.budget?.maxBytes ?? 0,
      truncated: input.scope?.truncated ?? false,
      dropped: input.scope ? [...input.scope.dropped] : [],
    },
    cost: { costUsd: 0, calls: 0 },
    cache: { hit: false },
    scope: {
      hash: input.scope?.hash ?? "",
      bytes: input.scope?.bytes ?? 0,
      truncated: input.scope?.truncated ?? false,
      dropped: input.scope ? [...input.scope.dropped] : [],
      specialists: input.scope ? [...input.scope.specialists] : [],
      uncheckedDomains: [],
    },
    elapsedMs: 0,
    ruleVersion: BATCH_REVIEW_RULE_VERSION,
  }
}

function resolveAgent(agent: BatchReviewOptions["agent"]): BatchReviewAgent | undefined {
  if (!agent) return undefined
  return typeof agent === "function" ? agent() : agent
}

function summarizeBlocking(findings: readonly BatchReviewFinding[]): string {
  return findings
    .filter((finding) => finding.blocking)
    .map((finding) => `${finding.path}:${finding.line} ${finding.contract} — ${finding.message}`)
    .join("; ")
}

/**
 * Run one batch review. Never throws for a missing/failing agent: the verdict
 * is then `unchecked` with the reason recorded, and `allowMerge` stays false —
 * silence is never a pass.
 */
export async function runBatchReview(options: BatchReviewOptions): Promise<BatchReviewVerdict> {
  const started = performance.now()
  const items = normalizeItems(options.items)
  const batchId = (options.batchId ?? items.map((item) => item.id).join("+")).trim() || "batch"
  const interaction = analyzeInteraction({ items: interactionItems(items), ...(options.neighbors ? { neighbors: options.neighbors } : {}) })

  if (!interaction.present) {
    const verdict = baseVerdict({
      batchId,
      items,
      interaction,
      status: "skipped",
      reason: interaction.reasons[0] ?? NO_INTERACTION_REASON,
    })
    return { ...verdict, consequence: routeConsequence({ status: "skipped", findings: [] }), elapsedMs: performance.now() - started }
  }

  const scope = buildReviewScope({ batchId, items, contracts: interaction.contracts, ...(options.budget ? { budget: options.budget } : {}) })
  const budget: BatchReviewBudget = { ...DEFAULT_BATCH_REVIEW_BUDGET, ...(options.budget ?? {}) }
  const base = baseVerdict({ batchId, items, interaction, status: "unchecked", reason: "", scope, budget })
  const cacheKey =
    options.cache && options.model
      ? batchReviewCacheKey({ scopeHash: scope.hash, model: options.model })
      : undefined

  const cached = cacheKey ? options.cache?.get(cacheKey) : undefined
  if (cached) {
    const findings = cached.findings.map((finding) => ({ ...finding }))
    const status: BatchReviewStatus = findings.some((finding) => finding.blocking) ? "blocked" : "pass"
    const consequence = routeConsequence({ status, findings, ...(options.root ? { root: options.root } : {}), ...(options.version ? { version: options.version } : {}) })
    return {
      ...base,
      status,
      reason: status === "blocked" ? `${findings.filter((finding) => finding.blocking).length} blocking finding(s)` : "cached verdict: no cross-item defect found",
      findings,
      rejected: cached.rejected,
      consequence,
      cost: { costUsd: 0, calls: 0 },
      cache: { key: cacheKey ?? "", hit: true },
      scope: { ...base.scope, specialists: cached.specialists, uncheckedDomains: cached.uncheckedDomains },
      elapsedMs: performance.now() - started,
    }
  }

  let agent: BatchReviewAgent | undefined
  try {
    agent = resolveAgent(options.agent)
  } catch (error) {
    // Building the agent can fail on configuration (an invalid `audit.semantic`
    // section, a transport that cannot resolve its model). That is not a pass:
    // the batch keeps the interaction surface, so the verdict is `unchecked`
    // with the constructor's error recorded.
    return {
      ...base,
      status: "unchecked",
      reason: `batch-review agent could not start: ${error instanceof Error ? error.message : String(error)}`,
      consequence: routeConsequence({ status: "unchecked", findings: [] }),
      ...(cacheKey ? { cache: { key: cacheKey, hit: false } } : {}),
      elapsedMs: performance.now() - started,
    }
  }
  if (!agent) {
    const consequence = routeConsequence({ status: "unchecked", findings: [] })
    return {
      ...base,
      status: "unchecked",
      reason: "no batch-review agent configured for a batch with an interaction surface",
      consequence,
      ...(cacheKey ? { cache: { key: cacheKey, hit: false } } : {}),
      elapsedMs: performance.now() - started,
    }
  }

  const files = evidenceFiles(items, interaction.contracts)
  const readFile = options.readFile
  const claimContext = { itemIds: items.map((item) => item.id), files, ...(readFile ? { readFile } : {}) }

  const findings: BatchReviewFinding[] = []
  const rejected: BatchClaimRejection[] = []
  const uncheckedDomains: BatchReviewDomain[] = []
  const runRole = async (role: "reviewer" | BatchReviewDomain): Promise<void> => {
    const prompt = renderBatchReviewPrompt({ role, batchId, scope, itemIds: items.map((item) => item.id) })
    const output = await agent.analyze({ role, label: `batch-review:${role}`, batchId, prompt, scope })
    const validated = validateBatchClaims(output, claimContext)
    for (const finding of validated.findings) {
      findings.push(role === "reviewer" ? finding : { ...finding, specialist: role })
    }
    rejected.push(...validated.rejected)
  }

  try {
    await runRole("reviewer")
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const usage = agent.usage?.() ?? { costUsd: 0, calls: 0 }
    return {
      ...base,
      status: "unchecked",
      reason: `batch-reviewer failed: ${reason}`,
      consequence: routeConsequence({ status: "unchecked", findings: [] }),
      cost: usage,
      ...(cacheKey ? { cache: { key: cacheKey, hit: false } } : {}),
      elapsedMs: performance.now() - started,
    }
  }

  const specialists = scope.specialists
  const specialistResults = await Promise.all(
    specialists.map(async (domain) => {
      const spent = agent.usage?.().costUsd ?? 0
      if (spent >= budget.maxCostUsd) return { domain, ok: false as const, reason: "budget" }
      try {
        await runRole(domain)
        return { domain, ok: true as const }
      } catch (error) {
        return { domain, ok: false as const, reason: error instanceof Error ? error.message : String(error) }
      }
    }),
  )
  for (const result of specialistResults) {
    if (!result.ok) uncheckedDomains.push(result.domain)
  }

  // Reviewer + specialist can report the same defect; the stable id collapses
  // them into one finding with the strongest blocking flag.
  const dedupedById = new Map<string, BatchReviewFinding>()
  for (const finding of findings) {
    const existing = dedupedById.get(finding.id)
    if (!existing) dedupedById.set(finding.id, finding)
    else dedupedById.set(finding.id, { ...existing, blocking: existing.blocking || finding.blocking })
  }
  const mergedFindings = [...dedupedById.values()]
  const blocking = mergedFindings.filter((finding) => finding.blocking)
  const status: BatchReviewStatus =
    blocking.length > 0 ? "blocked" : uncheckedDomains.length > 0 ? "unchecked" : "pass"
  const reason =
    status === "blocked"
      ? summarizeBlocking(mergedFindings)
      : status === "unchecked"
        ? `specialist coverage incomplete: ${uncheckedDomains.join(", ")}`
        : mergedFindings.length > 0
          ? `no blocking cross-item defect; ${mergedFindings.length} non-blocking finding(s)`
          : "no cross-item defect found"
  const consequence = routeConsequence({
    status,
    findings: mergedFindings,
    ...(options.root ? { root: options.root } : {}),
    ...(options.version ? { version: options.version } : {}),
  })
  const usage = agent.usage?.() ?? { costUsd: 0, calls: 0 }
  if (cacheKey && status !== "unchecked") {
    const answer: BatchCachedAnswer = {
      status: status === "blocked" ? "blocked" : "pass",
      findings: mergedFindings,
      rejected,
      specialists,
      uncheckedDomains,
    }
    options.cache?.set(cacheKey, answer)
  }

  return {
    ...base,
    status,
    reason,
    findings: mergedFindings,
    rejected,
    consequence,
    cost: usage,
    ...(cacheKey ? { cache: { key: cacheKey, hit: false } } : {}),
    scope: { ...base.scope, specialists, uncheckedDomains },
    elapsedMs: performance.now() - started,
  }
}

/**
 * One-line verdict plus evidence. Used by the merge seam, the worktree tool
 * output and the completion report; there is no second rendering.
 */
export function renderBatchReviewVerdict(verdict: BatchReviewVerdict): string {
  const head = `batch-review ${verdict.batchId}: ${verdict.status.toUpperCase()} — ${verdict.reason}`
  const lines = [head]
  lines.push(
    `scope: ${verdict.scope.bytes} byte(s), hash ${verdict.scope.hash.slice(0, 12)}${verdict.scope.truncated ? `, truncated (${verdict.scope.dropped.join(", ")})` : ""}`,
  )
  if (verdict.interaction.present) {
    lines.push(`interaction: ${verdict.interaction.pairs.length} overlapping pair(s), ${verdict.interaction.contracts.length} shared contract(s)`)
    for (const pair of verdict.interaction.pairs) lines.push(`  ${pair.a} <-> ${pair.b}: ${pair.reasons.join("; ")}`)
  } else {
    lines.push(`interaction: ${verdict.interaction.reasons.join("; ")} (checked: ${verdict.interaction.checked.join(", ")})`)
  }
  for (const finding of verdict.findings) {
    lines.push(
      `  ${finding.path}:${finding.line} ${finding.severity.toUpperCase()}/${finding.confidence}${finding.blocking ? " BLOCKING" : ""} ${finding.contract}`,
      `    ${finding.message}`,
      `    quote: ${finding.quote}`,
      `    affected: ${finding.affectedItems.join(", ")}`,
    )
  }
  for (const rejection of verdict.rejected) {
    lines.push(`  rejected claim: ${rejection.problems.join("; ")}`)
  }
  if (verdict.consequence.reopen.length > 0) lines.push(`re-open: ${verdict.consequence.reopen.join(", ")}`)
  if (verdict.consequence.backlog.length > 0) {
    lines.push(`backlog: ${verdict.consequence.backlog.map((ticket) => ticket.path ?? ticket.findingId).join(", ")}`)
  }
  if (verdict.consequence.hypothesis.length > 0) lines.push(`hypothesis (not blocking): ${verdict.consequence.hypothesis.join(", ")}`)
  lines.push(
    `cost: $${verdict.cost.costUsd.toFixed(4)}, ${verdict.cost.calls} call(s)${verdict.cost.tokens ? `, ${verdict.cost.tokens} token(s)` : ""}${verdict.cost.model ? `, model ${verdict.cost.model}` : ""}${verdict.cache.hit ? ", cache hit" : ""}; ${(verdict.elapsedMs / 1000).toFixed(1)}s`,
  )
  return lines.join("\n")
}

/** The merge seam's single question. */
export function batchReviewAllowsMerge(verdict: BatchReviewVerdict): boolean {
  return verdict.consequence.allowMerge
}
