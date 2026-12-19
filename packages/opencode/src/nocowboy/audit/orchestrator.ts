/**
 * Audit orchestrator: one run that collects every audit domain.
 *
 * Two domains exist, and they are not interchangeable:
 *
 *   - `project` (agents allowed) — the real project audit: the deterministic
 *     rules and language packs, the code-quality/security/legal/design passes,
 *     StackPack detection and rules, the NoCowboy profile, and the routed agent
 *     cells (security, api-db, ui-ux, design, a11y, perf, …) that
 *     `runFullAuditReport` resolves through the model policy. It writes
 *     `docs/audit/<date>-project-audit.md` and never touches the roadmap: an
 *     audit is a measurement, not a state transition.
 *   - `completion` (strictly 0 LLM) — the scan-only full audit, the roadmap
 *     verifier, the aggregate of every recorded batch-review verdict, and the
 *     only place `merged` becomes `done`. The roadmap half obeys the drain gate:
 *     `verify-roadmap --all` runs only when the plan has nothing left to start;
 *     mid-plan it is the scoped boundary check and promotes nothing. It writes
 *     `docs/audit/<date>-completion-audit.md`.
 *
 * Neither domain is reimplemented here. Both call their real entry point —
 * `runFullAuditReport` (the single report renderer) and `RoadmapAudit.run` — and
 * this module owns only what the domains themselves do not: bounded
 * concurrency, one shared budget, progress, cancellation, atomic artifacts and
 * resumption. A domain seam exists so the orchestration contract is testable
 * without paying for a scan, a verifier process or a provider.
 *
 * The completion domain owns no model seam at all: it cannot call an LLM even by
 * accident, which the tests pin by handing the orchestrator a semantic agent
 * that throws when called. Semantics for a completion verdict come from the
 * batch review and from the project audit, never from a new pass.
 *
 * What the orchestrator itself guarantees, independently of the domains:
 *
 *   - bounded concurrency, so domains run in parallel without unbounded work;
 *   - one shared budget (wall clock, tokens, USD). A cap that is reached stops
 *     scheduling instead of hanging: unfinished work is reported as `budget`,
 *     never as clean;
 *   - per-domain progress, so a long run is never a silent tool row;
 *   - cancellation that writes nothing torn: every artifact is rendered in
 *     memory and renamed into place, so a cancelled run cannot leave a
 *     half-written report;
 *   - resumption from a checkpoint keyed by a tree fingerprint.
 */

import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  completionAuditReportPath,
  fullAuditReportPath,
  runFullAuditReport,
  writeAtomic,
  type AuditReportReview,
  type FullAuditReportDeps,
  type FullAuditReportResult,
} from "./full-report"
import { defaultGitText, resolveReportDate, type GitText, type MarkdownSection } from "./markdown"
import { projectRunSummary, projectRunUsage } from "./orchestrator-project"
import type { SemanticAgent } from "./semantic/runner"
import type { AuditWorkflowResult } from "./workflow"
import * as RoadmapAudit from "../roadmap/audit"
import type { AuditRun } from "../roadmap/audit"
import { resolveAuditMode } from "../roadmap/audit-scope"
import { Autopilot } from "../session/autopilot"
import { listReviewQualityRuns, loadReviewQuality, summarizeReviewQuality } from "../roadmap/review-quality"

// ── Domains ────────────────────────────────────────────────────────────────

/**
 * The orchestrator's domains. Distinct from the routing domains in
 * `audit/routing/domains.ts`: those are agent cells inside the project audit,
 * these are the two whole-run modes.
 */
export const ORCHESTRATOR_DOMAINS = ["project", "completion"] as const
export type OrchestratorDomainId = (typeof ORCHESTRATOR_DOMAINS)[number]

export function isOrchestratorDomainId(value: unknown): value is OrchestratorDomainId {
  return value === "project" || value === "completion"
}

/**
 * Default artifact path for a domain. Both come from the one report module, so
 * the orchestrator and every other writer agree on the names.
 */
export function orchestratorReportPath(root: string, date: string, domain: OrchestratorDomainId): string {
  return domain === "completion" ? completionAuditReportPath(root, date) : fullAuditReportPath(root, date)
}

// ── Budget ─────────────────────────────────────────────────────────────────

export interface AuditBudgetLimits {
  /** Hard wall-clock ceiling for the whole run. */
  maxDurationMs: number
  /** Hard token ceiling for the whole run (charged by the domains). */
  maxTokens: number
  /** Hard USD ceiling for the whole run (charged by the domains). */
  maxCostUsd: number
}

/**
 * Default budget: a full scan plus an agent pass is minutes and a few dollars,
 * so the caps are generous but finite. A run that hits one stops scheduling.
 */
export const DEFAULT_AUDIT_BUDGET: AuditBudgetLimits = {
  maxDurationMs: 30 * 60_000,
  maxTokens: 2_000_000,
  maxCostUsd: 5,
}

export type AuditBudgetStop = "time" | "tokens" | "cost"

export interface AuditUsage {
  tokens?: number
  costUsd?: number
}

export interface AuditBudgetState {
  limits: AuditBudgetLimits
  tokensUsed: number
  costUsdUsed: number
  elapsedMs: number
  remainingMs: number
  /** The cap that stopped the run, or null while there is room. */
  stop: AuditBudgetStop | null
}

export interface AuditBudgetGovernor {
  readonly limits: AuditBudgetLimits
  /** Aborts when the wall-clock deadline passes or a charged cap is crossed. */
  readonly signal: AbortSignal
  state(): AuditBudgetState
  /** The cap that makes further work refuse to start, or null. */
  exhausted(): AuditBudgetStop | null
  /** Charge spend; returns the cap that is now crossed, if any. */
  charge(usage: AuditUsage): AuditBudgetStop | null
  /** Record a stop discovered by a domain and abort the remaining work. */
  stop(reason: AuditBudgetStop): void
  dispose(): void
}

function resolveBudgetLimits(overrides: Partial<AuditBudgetLimits> | undefined): AuditBudgetLimits {
  const merged = { ...DEFAULT_AUDIT_BUDGET, ...overrides }
  for (const key of ["maxDurationMs", "maxTokens", "maxCostUsd"] as const) {
    const value = merged[key]
    if (!Number.isFinite(value) || value < 0) {
      throw new AuditOrchestratorError(`audit budget requires a non-negative ${key}`)
    }
  }
  return merged
}

/**
 * The shared budget. One controller and one timer for the whole run, so two
 * domains cannot each spend the full allowance: a charge from either domain is
 * visible to both.
 */
export function createBudgetGovernor(input: {
  limits: AuditBudgetLimits
  signal?: AbortSignal
  now?: () => number
}): AuditBudgetGovernor {
  const now = input.now ?? Date.now
  const startedAt = now()
  const controller = new AbortController()
  let stop: AuditBudgetStop | null = null
  let tokensUsed = 0
  let costUsdUsed = 0

  const halt = (reason: AuditBudgetStop): void => {
    stop ??= reason
    if (!controller.signal.aborted) controller.abort(stop)
  }
  const onSignal = (): void => {
    if (!controller.signal.aborted) controller.abort("cancelled")
  }
  if (input.signal?.aborted) onSignal()
  else input.signal?.addEventListener("abort", onSignal, { once: true })

  const checkTime = (): AuditBudgetStop | null => {
    if (now() - startedAt >= input.limits.maxDurationMs) {
      halt("time")
      return stop
    }
    return null
  }
  const timer = setTimeout(() => halt("time"), Math.max(0, input.limits.maxDurationMs))
  // The deadline timer must not keep a finished process (or a test) alive.
  ;(timer as unknown as { unref?: () => void }).unref?.()

  const exhausted = (): AuditBudgetStop | null => {
    if (stop !== null) return stop
    return checkTime()
  }

  return {
    limits: input.limits,
    signal: controller.signal,
    state() {
      const elapsedMs = Math.max(0, now() - startedAt)
      return {
        limits: input.limits,
        tokensUsed,
        costUsdUsed,
        elapsedMs,
        remainingMs: Math.max(0, input.limits.maxDurationMs - elapsedMs),
        stop: exhausted(),
      }
    },
    exhausted,
    charge(usage) {
      tokensUsed += Math.max(0, usage.tokens ?? 0)
      costUsdUsed += Math.max(0, usage.costUsd ?? 0)
      if (tokensUsed > input.limits.maxTokens) halt("tokens")
      else if (costUsdUsed > input.limits.maxCostUsd) halt("cost")
      else checkTime()
      return stop
    },
    stop(reason) {
      halt(reason)
    },
    dispose() {
      clearTimeout(timer)
      input.signal?.removeEventListener("abort", onSignal)
    },
  }
}

/** `audit.orchestrator` from the project config. */
export interface OrchestratorSettings {
  /** Domains a bare `audit project-audit --all` runs; defaults to every domain. */
  domains?: OrchestratorDomainId[]
  /** Domains that may run at once. */
  concurrency?: number
  max_duration_ms?: number
  max_tokens?: number
  max_cost_usd?: number
  /** Resume completed domains from the checkpoint. */
  resume?: boolean
}

/**
 * Read `audit.orchestrator` from a config-shaped object. Kept structural (like
 * `semanticSettingsFromConfig`) so the audit engine does not depend on the
 * config schema.
 */
export function orchestratorSettingsFromConfig(config: {
  audit?: { orchestrator?: OrchestratorSettings } | undefined
}): OrchestratorSettings | undefined {
  const orchestrator = config.audit?.orchestrator
  if (!orchestrator) return undefined
  const settings: OrchestratorSettings = {}
  if (orchestrator.domains && orchestrator.domains.length > 0) {
    const domains: OrchestratorDomainId[] = []
    for (const domain of orchestrator.domains) {
      if (!isOrchestratorDomainId(domain)) {
        throw new AuditOrchestratorError(`unknown audit domain in audit.orchestrator.domains: ${String(domain)}`)
      }
      if (!domains.includes(domain)) domains.push(domain)
    }
    settings.domains = domains
  }
  for (const key of ["concurrency", "max_duration_ms", "max_tokens", "max_cost_usd"] as const) {
    const value = orchestrator[key]
    if (value !== undefined) {
      if (!Number.isFinite(value) || value < 0) {
        throw new AuditOrchestratorError(`audit.orchestrator.${key} must be a non-negative number`)
      }
      settings[key] = value
    }
  }
  if (orchestrator.resume !== undefined) settings.resume = orchestrator.resume
  return Object.keys(settings).length > 0 ? settings : undefined
}

// ── Domain contract ────────────────────────────────────────────────────────

export interface AuditDomainContext {
  root: string
  /** Deterministic report date (`YYYY-MM-DD`). */
  date: string
  /** Merged abort signal: the caller's cancel, the deadline, or a crossed cap. */
  signal: AbortSignal
  budget: AuditBudgetGovernor
  /** Progress line for the CLI/TUI. */
  progress: (line: string) => void
}

export type AuditDomainStatus = "completed" | "budget" | "cancelled" | "error"

export interface AuditDomainOutcome {
  status: AuditDomainStatus
  /** The domain's own verdict: false means the audit found something (FAIL). */
  ok: boolean
  error?: string
  /** Rendered artifact; the orchestrator owns the atomic write. */
  markdown?: string
  usage?: AuditUsage
  /** LLM calls the domain made. The completion domain must always report 0. */
  llmCalls?: number
  /** Human-readable verdict lines for the aggregate output. */
  summary?: readonly string[]
}

export interface AuditDomain {
  id: OrchestratorDomainId
  title: string
  /** Whether the domain may spend LLM calls at all. */
  llm: boolean
  run(context: AuditDomainContext): Promise<AuditDomainOutcome>
}

export class AuditOrchestratorError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AuditOrchestratorError"
  }
}

// ── Batch-review aggregation ───────────────────────────────────────────────

export interface BatchReviewAggregate {
  /** Run ids the storage knows about. */
  runIds: string[]
  /** Review-quality runs found on disk. */
  runs: number
  verdicts: number
  approved: number
  rejected: number
  /** Items whose latest verdict is APPROVED. */
  accepted: number
  sampled: number
  reReviewed: number
  /** Adversarial re-reviews that rejected the item. */
  confirmed: number
  pending: number
  escaped: number
  escapedFindings: number
  /** Combined (reReviewed - confirmed) / reReviewed; null until a re-review exists. */
  precision: number | null
  invalidLines: number
  /** Runs whose precision is below their threshold. */
  belowThresholdRuns: string[]
}

/**
 * Aggregate every batch-review verdict the storage knows about. A completion
 * audit must not invent semantics, so this is the only semantic input it has:
 * the verdicts the reviewers already recorded, summed across runs.
 */
export function aggregateBatchReview(root: string): BatchReviewAggregate {
  const aggregate: BatchReviewAggregate = {
    runIds: [],
    runs: 0,
    verdicts: 0,
    approved: 0,
    rejected: 0,
    accepted: 0,
    sampled: 0,
    reReviewed: 0,
    confirmed: 0,
    pending: 0,
    escaped: 0,
    escapedFindings: 0,
    precision: null,
    invalidLines: 0,
    belowThresholdRuns: [],
  }
  for (const run of listReviewQualityRuns(root)) {
    const log = loadReviewQuality(root, run)
    const summary = summarizeReviewQuality({ run, events: log.events, invalid: log.invalid })
    aggregate.runIds.push(run)
    aggregate.runs += 1
    aggregate.verdicts += summary.verdicts
    aggregate.approved += summary.approved
    aggregate.rejected += summary.rejected
    aggregate.accepted += summary.accepted
    aggregate.sampled += summary.sampled
    aggregate.reReviewed += summary.reReviewed
    aggregate.confirmed += summary.confirmed
    aggregate.pending += summary.pending
    aggregate.escaped += summary.escaped
    aggregate.escapedFindings += summary.escapedFindings
    aggregate.invalidLines += summary.invalidLines
    if (summary.belowThreshold) aggregate.belowThresholdRuns.push(run)
  }
  aggregate.precision =
    aggregate.reReviewed === 0 ? null : (aggregate.reReviewed - aggregate.confirmed) / aggregate.reReviewed
  aggregate.belowThresholdRuns.sort()
  return aggregate
}

/**
 * The aggregate in the shape the completion artifact renders. Absent when no
 * verdict was ever recorded: an empty review section would imply a review ran.
 */
export function toAuditReportReview(aggregate: BatchReviewAggregate): AuditReportReview | undefined {
  if (aggregate.verdicts === 0) return undefined
  return {
    run: aggregate.runIds.join(", "),
    verdicts: aggregate.verdicts,
    approved: aggregate.approved,
    rejected: aggregate.rejected,
    confirmed: aggregate.confirmed,
    escaped: aggregate.escaped,
    precision: aggregate.precision,
    belowThreshold: aggregate.belowThresholdRuns.length > 0,
  }
}

// ── Engine seams ───────────────────────────────────────────────────────────

/**
 * Everything the domains need from the outside world. Every seam is injectable
 * so the orchestration contract (budget, cancel, resume, 0 LLM) is testable
 * without a scan, a verifier process or a provider.
 */
export interface AuditOrchestratorDeps {
  /** Model seam. Only the project domain receives it. */
  semanticAgent?: SemanticAgent
  /** Model identity the semantic answers are cached under; required with `semanticAgent`. */
  semanticModel?: string
  semanticLimits?: { maxSymbols?: number; maxEdges?: number }
  /** Run the project domain as the agent audit; defaults to true. */
  audit?: boolean
  /** Attestations JSON text rendered in the project report's adversarial section. */
  attestations?: string
  /** 152-ФЗ legal attestations JSON text. */
  legalAttestations?: string
  /** Test/embedding overrides for a domain. */
  domains?: Partial<Record<OrchestratorDomainId, AuditDomain>>
  /** Workflow seam shared by both domains (one scan shape for tests). */
  runWorkflow?: (input: { root: string }) => Promise<AuditWorkflowResult>
  /** Report runner seam; defaults to the real `runFullAuditReport`. */
  runFullReport?: typeof runFullAuditReport
  runRoadmapAudit?: (input: {
    root: string
    signal: AbortSignal
    onProgress?: (line: string) => void
  }) => Promise<AuditRun>
  aggregateReview?: (root: string) => BatchReviewAggregate
  /** Deterministic git seam (date + fingerprint). */
  gitText?: GitText
  now?: () => number
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function zeroUsage(): AuditUsage {
  return { tokens: 0, costUsd: 0 }
}

function defaultRunRoadmapAudit(input: {
  root: string
  signal: AbortSignal
  onProgress?: (line: string) => void
}): Promise<AuditRun> {
  // The completion domain is a promotion path, so it obeys the same drain gate
  // as every other entry point: the whole-roadmap sweep runs only when the plan
  // has nothing left to start; otherwise this is the scoped boundary check and
  // promotes nothing. `codeAudit: false`: the orchestrator already ran the full
  // scan through the completion artifact and folds its verdict in. Without this
  // the completion audit would pay for two scans. `fullReport: false`: this run
  // writes the orchestrator's artifact, not a second one.
  const roadmap = RoadmapAudit.readRoadmapFile(input.root)
  const decision = roadmap.error
    ? ({ ok: true, mode: "scoped" } as const)
    : resolveAuditMode({ requested: "full", actionable: Autopilot.roadmapSummaryFrom(roadmap.json).actionable })
  return RoadmapAudit.run({
    root: input.root,
    mode: decision.ok ? decision.mode : "scoped",
    codeAudit: false,
    fullReport: false,
    signal: input.signal,
    ...(input.onProgress ? { onProgress: input.onProgress } : {}),
  })
}

/** Report deps a domain forwards to `runFullAuditReport`. */
function reportDeps(deps: AuditOrchestratorDeps): FullAuditReportDeps {
  return {
    ...(deps.runWorkflow ? { runWorkflow: deps.runWorkflow } : {}),
    ...(deps.gitText ? { gitText: deps.gitText } : {}),
  }
}

// ── Project domain ─────────────────────────────────────────────────────────

/**
 * `project-audit`: the real full audit — every deterministic domain, every
 * StackPack, and the routed agent cells the model policy allows. It renders the
 * shared report document in memory (one renderer for both artifacts) and never
 * writes the roadmap.
 */
export function createProjectAuditDomain(deps: AuditOrchestratorDeps = {}): AuditDomain {
  const runReport = deps.runFullReport ?? runFullAuditReport
  return {
    id: "project",
    title: "project audit (agents + rules + StackPacks + design/security/legal)",
    llm: true,
    async run(context) {
      context.progress("project: auditing every domain and StackPack")
      let result: FullAuditReportResult
      try {
        result = await runReport(
          {
            root: context.root,
            date: context.date,
            audit: deps.audit !== false,
            write: false,
            signal: context.signal,
            ...(deps.attestations ? { attestations: deps.attestations } : {}),
            ...(deps.legalAttestations ? { legalAttestations: deps.legalAttestations } : {}),
            onProgress: context.progress,
          },
          {
            ...reportDeps(deps),
            ...(deps.semanticAgent ? { semanticAgent: deps.semanticAgent } : {}),
            ...(deps.semanticModel ? { semanticModel: deps.semanticModel } : {}),
          },
        )
      } catch (error) {
        return { status: "error", ok: false, error: errorMessage(error), usage: zeroUsage(), llmCalls: 0 }
      }

      const { usage, llmCalls } = projectRunUsage(result)
      // A cancel that lands while the render finishes still wins: nothing is
      // written, so a cancelled run cannot leave a report it did not stand by.
      if (result.cancelled || context.signal.aborted) {
        return { status: "cancelled", ok: false, usage, llmCalls }
      }
      if (result.error) {
        return { status: "error", ok: false, error: result.error, usage, llmCalls }
      }
      const summary = projectRunSummary(result)

      const stoppedByBudget = context.budget.charge(usage)
      if (stoppedByBudget) {
        // The deterministic scan finished, so its report is worth writing; the
        // run is INCOMPLETE because the budget, not the code, stopped it.
        summary.unshift(`budget: stopped (${stoppedByBudget}) — the run is incomplete`)
        return {
          status: "budget",
          ok: false,
          error: `the project audit stopped on the ${stoppedByBudget} budget`,
          markdown: result.markdown,
          usage,
          llmCalls,
          summary,
        }
      }
      return {
        status: "completed",
        ok: result.exitCode === 0,
        markdown: result.markdown,
        usage,
        llmCalls,
        summary,
      }
    },
  }
}

// ── Completion domain ──────────────────────────────────────────────────────

/** The roadmap half of the completion artifact, appended to the shared report. */
export function renderRoadmapSection(result: AuditRun): MarkdownSection {
  const lines = [
    `- Verdict: ${result.ok ? "PASS" : "FAIL"}`,
    ...(result.command ? [`- Verifier command: \`${result.command}\``] : []),
    `- Roadmap: ${result.done}/${result.total} done`,
    `- Promoted to done: ${result.promoted.length === 0 ? "none" : result.promoted.join(", ")}`,
    `- Failed the audit (rework, stays merged): ${result.returned.length === 0 ? "none" : result.returned.join(", ")}`,
    ...(result.held && result.held.length > 0
      ? [`- Held merged (no batch-review evidence): ${result.held.join(", ")}`]
      : []),
    ...(result.reopened && result.reopened.length > 0 ? [`- Re-opened for a fix: ${result.reopened.join(", ")}`] : []),
    ...(result.skipped && result.skipped.length > 0
      ? [
          `- Skipped directives (not proven by this audit): ${result.skipped.length}`,
          ...result.skipped.map((item) => `  - ${item.id}: ${item.directive} (${item.reason})`),
        ]
      : []),
    ...(result.codeAudit
      ? [`- Code audit: ${result.codeAudit.command} — ${result.codeAudit.ok ? "PASS" : `FAIL exit ${result.codeAudit.exitCode}`}`]
      : []),
    ...(result.warnings.length > 0 ? ["", "Warnings:", ...result.warnings.map((warning) => `- ${warning}`)] : []),
  ]
  return { heading: "Roadmap verification and promotion", lines }
}

function appendRoadmapSection(markdown: string, section: MarkdownSection): string {
  const body = [`## ${section.heading}`, "", ...section.lines].join("\n")
  return `${markdown.trimEnd()}\n\n${body}\n`
}

/**
 * `completion-audit`: scan-only full audit + roadmap verifier + the recorded
 * batch-review verdicts, and the only promotion path. It has no model seam and
 * passes none downward, so it makes zero LLM calls by construction.
 */
export function createCompletionAuditDomain(deps: AuditOrchestratorDeps = {}): AuditDomain {
  const runReport = deps.runFullReport ?? runFullAuditReport
  const runRoadmap = deps.runRoadmapAudit ?? defaultRunRoadmapAudit
  const aggregateReview = deps.aggregateReview ?? aggregateBatchReview
  return {
    id: "completion",
    title: "completion audit (0 LLM: scan + roadmap verifier + batch-review aggregate)",
    llm: false,
    async run(context) {
      const batch = aggregateReview(context.root)
      const review = toAuditReportReview(batch)
      const before = context.budget.exhausted()
      if (before) {
        return {
          status: "budget",
          ok: false,
          error: `the completion audit stopped on the ${before} budget before the scan`,
          usage: zeroUsage(),
          llmCalls: 0,
        }
      }

      context.progress("completion: full scan (0 LLM)")
      let scan: FullAuditReportResult
      try {
        scan = await runReport(
          {
            root: context.root,
            date: context.date,
            completion: true,
            write: false,
            signal: context.signal,
            ...(review ? { review } : {}),
            onProgress: context.progress,
          },
          reportDeps(deps),
        )
      } catch (error) {
        return { status: "error", ok: false, error: errorMessage(error), usage: zeroUsage(), llmCalls: 0 }
      }
      if (scan.cancelled || context.signal.aborted) {
        return { status: "cancelled", ok: false, usage: zeroUsage(), llmCalls: 0 }
      }
      if (scan.error) {
        return { status: "error", ok: false, error: scan.error, usage: zeroUsage(), llmCalls: 0 }
      }

      const render = (roadmap?: AuditRun): string =>
        roadmap ? appendRoadmapSection(scan.markdown ?? "", renderRoadmapSection(roadmap)) : (scan.markdown ?? "")

      // Fail closed: a scan that cannot prove the code leaves nothing to
      // promote, and the roadmap verifier would promote on its own verdict.
      if (scan.exitCode !== 0) {
        return {
          status: "completed",
          ok: false,
          markdown: render(),
          usage: zeroUsage(),
          llmCalls: 0,
          summary: [
            "completion: FAIL",
            `scan: exit ${scan.exitCode} (${scan.findings} finding(s), ${scan.confirmed} confirmed)`,
            "roadmap: not run (the scan did not pass), nothing promoted",
            `batch-review: ${batch.runs} run(s), ${batch.verdicts} verdict(s)`,
          ],
        }
      }

      const afterScan = context.budget.exhausted()
      if (afterScan) {
        return {
          status: "budget",
          ok: false,
          error: `the completion audit stopped on the ${afterScan} budget before the roadmap verifier`,
          markdown: render(),
          usage: zeroUsage(),
          llmCalls: 0,
          summary: ["completion: STOPPED (budget) before the roadmap verifier", `scan: exit ${scan.exitCode}`],
        }
      }

      context.progress("completion: roadmap verifier")
      let roadmap: AuditRun
      try {
        roadmap = await runRoadmap({
          root: context.root,
          signal: context.signal,
          onProgress: context.progress,
        })
      } catch (error) {
        return {
          status: "error",
          ok: false,
          error: `roadmap verification failed: ${errorMessage(error)}`,
          markdown: render(),
          usage: zeroUsage(),
          llmCalls: 0,
        }
      }
      if (context.signal.aborted && roadmap.interrupted !== true) {
        return { status: "cancelled", ok: false, usage: zeroUsage(), llmCalls: 0 }
      }

      return {
        status: "completed",
        ok: roadmap.ok,
        markdown: render(roadmap),
        usage: zeroUsage(),
        llmCalls: 0,
        summary: [
          `completion: ${roadmap.ok ? "PASS" : "FAIL"}`,
          `scan: exit ${scan.exitCode} (${scan.findings} finding(s), ${scan.confirmed} confirmed)`,
          `roadmap: promoted ${roadmap.promoted.length} item(s), ${roadmap.returned.length} failed the audit (rework)`,
          `batch-review: ${batch.runs} run(s), ${batch.verdicts} verdict(s), ${batch.confirmed} confirmed defect(s)`,
        ],
      }
    },
  }
}

// ── Resume checkpoint ──────────────────────────────────────────────────────

export const ORCHESTRATOR_CHECKPOINT_PATH = ".nocowboy/audit/orchestrator-state.json"
export const ORCHESTRATOR_STATE_VERSION = 1

interface DomainCheckpoint {
  fingerprint: string
  report?: string
  at: string
  usage: { tokens: number; costUsd: number }
  llmCalls: number
}

interface OrchestratorCheckpoint {
  version: number
  root: string
  domains: Record<string, DomainCheckpoint>
}

function readCheckpoint(path: string, root: string): OrchestratorCheckpoint | undefined {
  if (!existsSync(path)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as Partial<OrchestratorCheckpoint>
    if (parsed.version !== ORCHESTRATOR_STATE_VERSION) return undefined
    if (parsed.root !== root) return undefined
    if (!parsed.domains || typeof parsed.domains !== "object") return undefined
    return parsed as OrchestratorCheckpoint
  } catch {
    // Derived state: a torn or foreign checkpoint is a cold start, not a failure.
    return undefined
  }
}

function saveCheckpoint(path: string, checkpoint: OrchestratorCheckpoint): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify(checkpoint, null, 2) + "\n", "utf-8")
    renameSync(temporary, path)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

/**
 * Paths the orchestrator writes itself. They are outputs of a run, not part of
 * the tree it audited, so they must not enter the resume identity: without the
 * exclusions a checkpoint saved before its artifact is written could never match
 * on the next run (`git status` would show `?? docs/audit/<date>-…`), and every
 * domain would restart — paying the agent pass twice. A genuine source edit
 * still shows up and still invalidates the checkpoint.
 */
const FINGERPRINT_EXCLUDES = ["docs/audit", ".nocowboy/audit"] as const

/**
 * Identity of the audited tree: HEAD plus the working-tree state, minus the
 * paths this module and the audit workflow write (`docs/audit`, the checkpoint
 * and the workflow cache under `.nocowboy/audit`). A resume may only skip a
 * domain whose tree is byte-identical to the run that finished it; a changed
 * file, a new commit or a different date invalidates it.
 */
export function treeFingerprint(root: string, date: string, git: GitText = defaultGitText): string {
  const head = git(["rev-parse", "HEAD"], root) ?? "no-head"
  const status =
    git(
      ["status", "--porcelain", "--", ".", ...FINGERPRINT_EXCLUDES.map((path) => `:(exclude)${path}`)],
      root,
    ) ?? ""
  return createHash("sha256").update(JSON.stringify([root, date, head, status])).digest("hex")
}

// ── Orchestrator ───────────────────────────────────────────────────────────

export type AuditDomainRunStatus = AuditDomainStatus | "skipped" | "resumed"

export interface AuditDomainResult {
  id: OrchestratorDomainId
  status: AuditDomainRunStatus
  ok: boolean
  report?: string
  error?: string
  usage: { tokens: number; costUsd: number }
  llmCalls: number
  summary: string[]
}

export interface AuditOrchestratorOptions {
  root: string
  /** Domains to run; defaults to every domain. */
  domains?: readonly OrchestratorDomainId[]
  /** Deterministic date; defaults to the last commit date, then SOURCE_DATE_EPOCH. */
  date?: string
  budget?: Partial<AuditBudgetLimits>
  /** Domains that may run at once; defaults to every selected domain. */
  concurrency?: number
  /** Caller cancellation. A cancelled run writes no report. */
  signal?: AbortSignal
  /** Resume completed domains from the checkpoint; defaults to true. */
  resume?: boolean
  /** Checkpoint file; `null` disables it. Defaults to `.nocowboy/audit/orchestrator-state.json`. */
  checkpointPath?: string | null
  /** Write artifacts; defaults to true. */
  write?: boolean
  /** Report path overrides per domain. */
  output?: Partial<Record<OrchestratorDomainId, string>>
  onProgress?: (line: string) => void
}

export interface AuditOrchestratorResult {
  ok: boolean
  cancelled: boolean
  /** Why the run stopped early, if it did. */
  stoppedBy: AuditBudgetStop | null
  date: string
  domains: AuditDomainResult[]
  budget: AuditBudgetState
  reports: Partial<Record<OrchestratorDomainId, string>>
  /** 0 pass, 1 a domain failed, 2 incomplete (cancelled or budget-stopped). */
  exitCode: number
  error?: string
}

/** Bounded concurrency: at most `limit` workers pull from the queue. */
async function runBounded<T>(items: readonly T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  const width = Math.max(1, Math.min(limit, items.length))
  let cursor = 0
  const lanes = Array.from({ length: width }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      const item = items[index]
      if (item === undefined) continue
      await worker(item)
    }
  })
  await Promise.all(lanes)
}

function resolveDomainIds(options: AuditOrchestratorOptions): OrchestratorDomainId[] {
  const selected = options.domains ?? ORCHESTRATOR_DOMAINS
  if (selected.length === 0) throw new AuditOrchestratorError("an audit run needs at least one domain")
  const ids: OrchestratorDomainId[] = []
  for (const id of selected) {
    if (!isOrchestratorDomainId(id)) throw new AuditOrchestratorError(`unknown audit domain: ${String(id)}`)
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

function failedResult(date: string, error: string): AuditOrchestratorResult {
  const empty = createBudgetGovernor({ limits: DEFAULT_AUDIT_BUDGET })
  const state = empty.state()
  empty.dispose()
  return {
    ok: false,
    cancelled: false,
    stoppedBy: null,
    date,
    domains: [],
    budget: state,
    reports: {},
    exitCode: 2,
    error,
  }
}

function resolveRunIdentity(options: AuditOrchestratorOptions, deps: AuditOrchestratorDeps): { ok: true; value: { date: string; ids: OrchestratorDomainId[]; limits: AuditBudgetLimits; git: GitText } } | { ok: false; result: AuditOrchestratorResult } {
  const git = deps.gitText ?? defaultGitText
  const root = options.root
  let date: string
  try {
    date = resolveReportDate(root, options.date, git)
  } catch (error) {
    return { ok: false, result: failedResult(options.date ?? "", errorMessage(error)) }
  }
  try {
    return { ok: true, value: { date, ids: resolveDomainIds(options), limits: resolveBudgetLimits(options.budget), git } }
  } catch (error) {
    return { ok: false, result: failedResult(date, errorMessage(error)) }
  }
}

function resolveCheckpoint(options: AuditOrchestratorOptions, root: string): { path: string | undefined; checkpoint: OrchestratorCheckpoint | undefined } {
  const path =
    options.resume === false || options.checkpointPath === null
      ? undefined
      : (options.checkpointPath ?? join(root, ORCHESTRATOR_CHECKPOINT_PATH))
  const checkpoint = path
    ? (readCheckpoint(path, root) ?? { version: ORCHESTRATOR_STATE_VERSION, root, domains: {} })
    : undefined
  return { path, checkpoint }
}

function resolveRunRuntime(options: AuditOrchestratorOptions, deps: AuditOrchestratorDeps, limits: AuditBudgetLimits, now: () => number) {
  const domains: Record<OrchestratorDomainId, AuditDomain> = {
    project: deps.domains?.project ?? createProjectAuditDomain(deps),
    completion: deps.domains?.completion ?? createCompletionAuditDomain(deps),
  }
  const budget = createBudgetGovernor({ limits, now, ...(options.signal ? { signal: options.signal } : {}) })
  const progress = options.onProgress ?? (() => {})
  const write = options.write !== false
  return { domains, budget, progress, write }
}

/**
 * Run the selected domains under one budget, with progress, cancellation and
 * resumption. Never throws for an expected failure: a cancelled run, a spent
 * budget and a domain error are all returned as results.
 */
export async function runAuditOrchestrator(
  options: AuditOrchestratorOptions,
  deps: AuditOrchestratorDeps = {},
): Promise<AuditOrchestratorResult> {
  const now = deps.now ?? Date.now
  const root = options.root
  const identity = resolveRunIdentity(options, deps)
  if (!identity.ok) return identity.result
  const { date, ids, limits, git } = identity.value
  const { domains, budget, progress, write } = resolveRunRuntime(options, deps, limits, now)
  const { path: checkpointPath, checkpoint } = resolveCheckpoint(options, root)
  const fingerprintFor = (): string => treeFingerprint(root, date, git)
  const results = new Map<OrchestratorDomainId, AuditDomainResult>()
  const reports: Partial<Record<OrchestratorDomainId, string>> = {}

  const record = (result: AuditDomainResult): void => {
    results.set(result.id, result)
    if (result.report) reports[result.id] = result.report
  }

  const runOne = async (id: OrchestratorDomainId): Promise<void> => {
    const domain = domains[id]
    if (options.signal?.aborted) {
      record({ id, status: "cancelled", ok: false, usage: { tokens: 0, costUsd: 0 }, llmCalls: 0, summary: ["cancelled before start"] })
      progress(`audit ${id}: cancelled before start`)
      return
    }
    const stopped = budget.exhausted()
    if (stopped) {
      record({
        id,
        status: "skipped",
        ok: false,
        error: `budget exhausted (${stopped}); this domain did not run`,
        usage: { tokens: 0, costUsd: 0 },
        llmCalls: 0,
        summary: [`skipped: ${stopped} budget`],
      })
      progress(`audit ${id}: skipped — ${stopped} budget exhausted`)
      return
    }
    const fingerprint = fingerprintFor()
    const previous = checkpoint?.domains[id]
    if (previous && previous.fingerprint === fingerprint) {
      const reportExists = previous.report !== undefined && (!write || existsSync(previous.report))
      if (reportExists) {
        record({
          id,
          status: "resumed",
          ok: true,
          ...(previous.report ? { report: previous.report } : {}),
          usage: previous.usage,
          llmCalls: previous.llmCalls,
          summary: [`resumed: already completed for this tree${previous.report ? ` (${previous.report})` : ""}`],
        })
        progress(`audit ${id}: resumed from the checkpoint, not re-run`)
        return
      }
    }

    progress(`audit ${id}: start — ${domain.title}`)
    let outcome: AuditDomainOutcome
    try {
      outcome = await domain.run({
        root,
        date,
        signal: budget.signal,
        budget,
        progress: (line) => progress(`audit ${id}: ${line}`),
      })
    } catch (error) {
      outcome = { status: "error", ok: false, error: errorMessage(error) }
    }

    const usage = { tokens: outcome.usage?.tokens ?? 0, costUsd: outcome.usage?.costUsd ?? 0 }
    budget.charge(usage)
    // A cancel that lands while the domain finishes still wins: the artifact is
    // not written, so a cancelled run cannot leave a report it did not stand by.
    // Budget exhaustion is the domain's own call (it knows what it did and did
    // not check); the run-level verdict turns over-budget into `INCOMPLETE` below.
    let status: AuditDomainStatus = outcome.status
    if (options.signal?.aborted && status === "completed") status = "cancelled"

    let report: string | undefined
    if (write && outcome.markdown !== undefined && status !== "cancelled") {
      const path = options.output?.[id] ?? orchestratorReportPath(root, date, id)
      try {
        if (writeAtomic(path, outcome.markdown, options.signal)) report = path
        else status = "cancelled"
      } catch (error) {
        record({
          id,
          status: "error",
          ok: false,
          error: `cannot write ${path}: ${errorMessage(error)}`,
          usage,
          llmCalls: outcome.llmCalls ?? 0,
          summary: [...(outcome.summary ?? [])],
        })
        progress(`audit ${id}: cannot write ${path}: ${errorMessage(error)}`)
        return
      }
    }

    const result: AuditDomainResult = {
      id,
      status,
      ok: status === "completed" && outcome.ok,
      ...(report ? { report } : {}),
      ...(outcome.error ? { error: outcome.error } : {}),
      usage,
      llmCalls: outcome.llmCalls ?? 0,
      summary: [...(outcome.summary ?? [])],
    }
    record(result)
    if (checkpoint && checkpointPath && status === "completed" && !options.signal?.aborted) {
      checkpoint.domains[id] = {
        fingerprint,
        ...(report ? { report } : {}),
        at: new Date(now()).toISOString(),
        usage,
        llmCalls: outcome.llmCalls ?? 0,
      }
      try {
        saveCheckpoint(checkpointPath, checkpoint)
      } catch {
        // The checkpoint is best-effort: failing to persist it must not fail the audit.
      }
    }
    progress(`audit ${id}: ${status}${report ? ` — ${report}` : ""}`)
  }

  try {
    const concurrency = options.concurrency ?? ids.length
    await runBounded(ids, concurrency, runOne)
  } finally {
    budget.dispose()
  }

  const ordered = ids.map((id) => results.get(id)).filter((value): value is AuditDomainResult => value !== undefined)
  const cancelled = options.signal?.aborted === true
  const budgetStop = budget.state().stop
  const incomplete = cancelled || budgetStop !== null || ordered.some((result) => result.status === "skipped" || result.status === "budget")
  const failed = ordered.some((result) => result.status === "error" || (result.status === "completed" && !result.ok))
  const ok = !incomplete && !failed && ordered.length === ids.length && ordered.every((result) => result.ok || result.status === "resumed")
  const exitCode = ok ? 0 : incomplete ? 2 : 1

  return {
    ok,
    cancelled,
    stoppedBy: budgetStop,
    date,
    domains: ordered,
    budget: budget.state(),
    reports,
    exitCode,
  }
}

/** Human-readable one-liner block for the CLI/TUI. */
export function formatAuditOrchestratorResult(result: AuditOrchestratorResult): string {
  const verdict = result.ok ? "PASS" : result.exitCode === 2 ? "INCOMPLETE" : "FAIL"
  const lines = [
    `Audit orchestrator: ${verdict} (exit ${result.exitCode}) — ${result.date}`,
    `budget: ${result.budget.elapsedMs}ms of ${result.budget.limits.maxDurationMs}ms, ${result.budget.tokensUsed} of ${result.budget.limits.maxTokens} token(s), ${result.budget.costUsdUsed.toFixed(4)} of ${result.budget.limits.maxCostUsd.toFixed(4)} USD${result.stoppedBy ? ` — stopped by: ${result.stoppedBy}` : ""}`,
    ...(result.cancelled ? ["cancelled: no report was written for the unfinished domains"] : []),
  ]
  for (const domain of result.domains) {
    lines.push("", `${domain.id}: ${domain.status}${domain.ok ? "" : " (verdict FAIL)"}${domain.report ? ` — ${domain.report}` : ""}`)
    if (domain.error) lines.push(`  error: ${domain.error}`)
    if (domain.llmCalls === 0) lines.push("  llm calls: 0")
    else lines.push(`  llm calls: ${domain.llmCalls}`)
    for (const line of domain.summary) lines.push(`  ${line}`)
  }
  if (result.error) lines.push("", `error: ${result.error}`)
  return lines.join("\n")
}
