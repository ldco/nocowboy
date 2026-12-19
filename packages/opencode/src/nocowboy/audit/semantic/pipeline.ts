/**
 * Production semantic audit pipeline.
 *
 * `runner.ts` resolves one subsystem. This module is the production consumer:
 * it accepts the subsystems to inspect, loads nothing by itself, builds the
 * coverage ledger and returns one report with every finding and every unchecked
 * zone. The semantic agent is injected at this seam; the CLI supplies an agent
 * that reads an out-of-process verdict, tests supply a deterministic fake.
 *
 * Unchecked is never silent: a subsystem without a pack, a failed agent run or
 * invalid output stays in the coverage ledger, and the caller must treat the
 * run as incomplete.
 */

import { dedupeFindings, type AuditFinding } from "../finding"
import type { GraphSnapshot } from "../../knowledge-graph/provider"
import type { ContextBundle } from "../context/types"
import type { StackPromptSection } from "../stacks/types"
import type { LanguagePack } from "../languages/types"
import type { Requirement } from "../requirements"
import type { AuditDomainId } from "../routing"
import { SemanticCoverageLedger, type SemanticCoverage } from "./ledger"
import { semanticCacheIdentity, type SemanticCache, type SemanticCachedResult } from "./cache"
import {
  DEFAULT_MAX_SLICE_EDGES,
  DEFAULT_MAX_SLICE_SYMBOLS,
  isSemanticScopePath,
} from "./slice"
import {
  runSemanticSubsystem,
  type RunSemanticSubsystemOptions,
  type SemanticAgent,
  type SemanticAgentUsage,
  type SemanticRejection,
  type SemanticRunResult,
  type SemanticRunStatus,
} from "./runner"
import { SEMANTIC_RULE_VERSION } from "./validator"

export interface SemanticSubsystemInput {
  /** Stable subsystem name shown in coverage, e.g. the language id. */
  name: string
  language: string
  files: readonly string[]
  /** `undefined` means the language has no pack; the run is reported unchecked. */
  pack?: LanguagePack
  /** Bounded source context for this subsystem; omitted means symbols-only. */
  context?: ContextBundle
  /** Prompt recipes of the StackPacks detected in this subsystem's files. */
  stacks?: readonly StackPromptSection[]
  /** Specialist domain selected by the routing matrix. */
  domain?: AuditDomainId
  /** Requirements mapped to this zone. */
  requirements?: readonly Requirement[]
  /** Routing cell id; defaults to the subsystem name. */
  cell?: string
}

interface SemanticAuditLimits {
  maxSymbols?: number
  maxEdges?: number
}

interface SemanticAuditOptions {
  subsystems: readonly SemanticSubsystemInput[]
  agent: SemanticAgent
  /**
   * Lookup for an already-computed result, keyed by the caller's stable cell
   * identity plus the context/requirements hash. A hit skips the agent call.
   */
  cache?: Pick<SemanticCache, "get" | "set">
  graph?: GraphSnapshot
  /** Deterministic findings from the same run; filtered to the zone per slice. */
  findings?: readonly AuditFinding[]
  limits?: SemanticAuditLimits
}

interface SemanticSubsystemStatus {
  subsystem: string
  language: string
  cell?: string
  domain?: string
  status: SemanticRunStatus
}

export interface SemanticAuditReport {
  results: SemanticRunResult[]
  statuses: SemanticSubsystemStatus[]
  findings: AuditFinding[]
  rejected: SemanticRejection[]
  coverage: SemanticCoverage
  /** Rule version stamped on semantic findings. */
  ruleVersion: string
  /** Agent spend for this pass in USD; 0 when the agent cannot price its calls. */
  costUsd: number
  /** Wall-clock time of the whole pass, including validation and retries. */
  elapsedMs: number
  /** Agent usage totals, when the agent reports them. */
  usage?: SemanticAgentUsage
  /** Cells served from the cache; these spent no tokens. */
  cacheHits: number
  /** Rendered coverage block (checked and unchecked zones both named). */
  text: string
  /** Model policy identity and per-domain spend, when the agent reports one. */
  policy?: import("../policy/report-types").AuditPolicySummary
}

function semanticSubsystemInput(
  subsystem: SemanticSubsystemInput, options: SemanticAuditOptions,
  limits: { maxSymbols: number; maxEdges: number },
): RunSemanticSubsystemOptions {
  return {
    subsystem: subsystem.name,
    language: subsystem.language,
    files: subsystem.files.filter(isSemanticScopePath),
    agent: options.agent,
    ...(subsystem.pack ? { pack: subsystem.pack } : {}), ...(subsystem.context ? { context: subsystem.context } : {}),
    ...(subsystem.stacks?.length ? { stacks: subsystem.stacks } : {}), ...(subsystem.domain ? { domain: subsystem.domain } : {}),
    ...(subsystem.requirements ? { requirements: subsystem.requirements } : {}), ...(subsystem.cell ? { cell: subsystem.cell } : {}),
    ...(options.graph ? { graph: options.graph } : {}), ...(options.findings ? { findings: options.findings } : {}),
    ...limits,
  }
}

/** Run every supplied subsystem through the injected agent, collecting coverage. */
export async function runSemanticAudit(options: SemanticAuditOptions): Promise<SemanticAuditReport> {
  const started = performance.now()
  const ledger = new SemanticCoverageLedger()
  const results: SemanticRunResult[] = []
  const findings: AuditFinding[] = []
  const rejected: SemanticRejection[] = []
  let cacheHits = 0
  const limits = {
    maxSymbols: options.limits?.maxSymbols ?? DEFAULT_MAX_SLICE_SYMBOLS,
    maxEdges: options.limits?.maxEdges ?? DEFAULT_MAX_SLICE_EDGES,
  }

  for (const subsystem of options.subsystems) {
    const input = semanticSubsystemInput(subsystem, options, limits)
    const cacheKey = semanticCacheIdentity(subsystem)
    const cached = options.cache?.get(cacheKey)
    if (cached) cacheHits += 1
    const result = cached ? cachedResult(subsystem, cached) : await runSemanticSubsystem(input)
    if (!cached && options.cache && result.checked) {
      options.cache.set(cacheKey, { status: result.status, reason: result.reason, findings: result.findings, rejected: result.rejected })
    }
    ledger.record(result)
    results.push(result)
    findings.push(...result.findings)
    rejected.push(...result.rejected)
  }

  const elapsedMs = performance.now() - started
  const usage = options.agent.usage?.()
  const coverage = ledger.coverage()
  return {
    results,
    // Two specialists can report the same defect. The stable id makes it one
    // finding with merged evidence; dedupe is part of the coverage contract,
    // not a display concern.
    findings: dedupeFindings(findings),
    statuses: results.map((result) => ({
      subsystem: result.subsystem,
      language: result.language,
      ...(result.cell ? { cell: result.cell } : {}),
      ...(result.domain ? { domain: result.domain } : {}),
      status: result.status,
    })),
    rejected,
    coverage,
    ruleVersion: SEMANTIC_RULE_VERSION,
    costUsd: usage?.costUsd ?? 0,
    elapsedMs,
    ...(usage ? { usage } : {}),
    cacheHits,
    text: `${ledger.render()}\n${renderSemanticRunStats({ costUsd: usage?.costUsd ?? 0, elapsedMs, usage, cacheHits })}`,
    ...(options.agent.policy ? { policy: options.agent.policy() } : {}),
  }
}

function cachedResult(subsystem: SemanticSubsystemInput, cached: SemanticCachedResult): SemanticRunResult {
  return {
    subsystem: subsystem.name,
    language: subsystem.language,
    ...(subsystem.cell ? { cell: subsystem.cell } : {}),
    ...(subsystem.domain ? { domain: subsystem.domain } : {}),
    requirementIds: (subsystem.requirements ?? []).map((requirement) => requirement.id),
    status: cached.status,
    checked: cached.status !== "unchecked",
    reason: cached.reason || (cached.status === "unchecked" ? "cached-unchecked" : "cached"),
    findings: cached.findings,
    rejected: cached.rejected,
    slice: {
      subsystem: subsystem.name,
      language: subsystem.language,
      files: [...subsystem.files],
      symbols: [],
      callEdges: [],
      importEdges: [],
      findings: [],
      stats: { symbols: 0, callEdges: 0, importEdges: 0, findings: 0, truncated: false },
    },
    elapsedMs: 0,
  }
}

/** One-line cost/time footer appended to the coverage block. */
export function renderSemanticRunStats(input: {
  costUsd: number
  elapsedMs: number
  usage?: SemanticAgentUsage
  cacheHits?: number
}): string {
  const seconds = (input.elapsedMs / 1000).toFixed(1)
  const model = input.usage?.model ? `, model ${input.usage.model}` : ""
  const calls = input.usage ? `, ${input.usage.calls} call(s)` : ""
  const tokens =
    input.usage?.tokens !== undefined && input.usage.tokens > 0 ? `, ${input.usage.tokens} token(s)` : ""
  const cached = input.cacheHits ? `, ${input.cacheHits} cache hit(s)` : ""
  return `semantic run: ${seconds}s, $${input.costUsd.toFixed(4)}${calls}${tokens}${model}${cached}`
}

/**
 * Agent adapter for an out-of-process semantic verifier. The verdict file is
 * produced by the agent session and merged here; a missing subsystem verdict is
 * an agent error, so the zone stays `unchecked` instead of being reported clean.
 */
export function createAttestedSemanticAgent(output: unknown): SemanticAgent {
  return {
    async analyze(request) {
      if (Array.isArray(output)) return output
      if (!output || typeof output !== "object") {
        throw new Error("semantic output must be an array, { findings: [...] } or { subsystems: { ... } }")
      }
      const record = output as Record<string, unknown>
      if (Array.isArray(record.findings)) return record.findings
      const subsystems = record.subsystems
      if (subsystems && typeof subsystems === "object" && !Array.isArray(subsystems)) {
        const table = subsystems as Record<string, unknown>
        if (!(request.subsystem in table)) {
          throw new Error(`semantic output has no verdict for subsystem ${request.subsystem}`)
        }
        return table[request.subsystem]
      }
      throw new Error("semantic output must be an array, { findings: [...] } or { subsystems: { ... } }")
    },
  }
}
