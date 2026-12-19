/**
 * The audit policy in the live path.
 *
 * `SemanticAgent` is the seam the semantic pipeline calls once per routed cell.
 * This router makes the resolved policy real:
 *
 *   - it dispatches by `request.domain`, so `audit.domains.<domain>.model`
 *     selects the model an audit agent actually runs on;
 *   - it refuses a call (and records the domain `unchecked`) when the policy
 *     says the role is unavailable, the egress rule denies the provider, or the
 *     budget is exhausted — a refused cell can never become `clean`;
 *   - it redacts the prompt before the transport sees it;
 *   - it records per-domain model identity, prompt hash, calls, tokens, cost and
 *     elapsed time for the report.
 */

import { createHash } from "node:crypto"
import { requirementsHash } from "../requirements"
import { redactForEgress } from "./redaction"
import type { SemanticAgent, SemanticAgentRequest, SemanticAgentUsage } from "../semantic/runner"
import { describeBudget, type AuditBudget } from "./budget"
import { DEFAULT_SEMANTIC_RETRIES, DEFAULT_SEMANTIC_TIMEOUT_MS, VISION_DOMAINS } from "./defaults"
import type { AuditDomainUsage, AuditModelIdentity, AuditPolicySummary } from "./report-types"
import type { AuditDomainPolicy, AuditModelRef, AuditPolicy } from "./types"

/** How a production adapter builds one agent for one resolved model. */
export interface PolicyAgentFactory {
  create(input: { domain: string; model: AuditModelRef }): SemanticAgent
}

export interface CreatePolicyAgentOptions {
  policy: AuditPolicy
  factory: PolicyAgentFactory
  budget?: AuditBudget
  /** Literal secret values removed from every prompt before sending. */
  secrets?: readonly string[]
  /** Wall clock; injectable for tests. */
  now?: () => number
}

/** A policy refusal is an agent error, so the runner records the cell `unchecked`. */
export class AuditPolicyBlocked extends Error {
  readonly domain: string
  constructor(domain: string, reason: string) {
    super(`audit domain ${domain} is unchecked: ${reason}`)
    this.name = "AuditPolicyBlocked"
    this.domain = domain
  }
}

interface DomainStats {
  calls: number
  tokens: number
  costUsd: number
  elapsedMs: number
  redactions: number
  promptHash?: string
  sliceHash?: string
  requirementHash?: string
  model?: AuditModelRef
  status: "ok" | "unchecked"
  reason?: string
}

function emptyStats(): DomainStats {
  return { calls: 0, tokens: 0, costUsd: 0, elapsedMs: 0, redactions: 0, status: "ok" }
}

function nonNegative(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0
}

function hashPrompt(prompt: string): string {
  return createHash("sha256").update(prompt).digest("hex")
}

/** Deterministic hash of a JSON value; used for the slice identity. */
function hashJson(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

function domainPolicy(policy: AuditPolicy, domain: string): AuditDomainPolicy {
  return policy.domains[domain] ?? policy.default
}

function modelKey(model: AuditModelRef): string {
  return `${model.provider}/${model.model}`
}

/** Build the semantic agent that enforces the audit model policy. */
export function createPolicySemanticAgent(options: CreatePolicyAgentOptions): SemanticAgent {
  const { policy, factory } = options
  const now = options.now ?? (() => Date.now())
  const secrets = options.secrets ?? []
  const agents = new Map<string, SemanticAgent>()
  const stats = new Map<string, DomainStats>()

  const stat = (domain: string): DomainStats => {
    const current = stats.get(domain)
    if (current) return current
    const created = emptyStats()
    stats.set(domain, created)
    return created
  }

  const blocked = (domain: string, reason: string): AuditPolicyBlocked => {
    const current = stat(domain)
    current.status = "unchecked"
    current.reason = reason
    return new AuditPolicyBlocked(domain, reason)
  }

  const agentFor = (domain: string, model: AuditModelRef): SemanticAgent => {
    const key = `${domain}\u0000${modelKey(model)}`
    const existing = agents.get(key)
    if (existing) return existing
    const created = factory.create({ domain, model })
    agents.set(key, created)
    return created
  }

  const invoke = async (request: SemanticAgentRequest): Promise<unknown> => {
    const domain = request.domain ?? "default"
    const resolved = domainPolicy(policy, domain)
    if (resolved.status !== "ok") throw blocked(domain, resolved.reason ?? "the role model is unavailable")

    let model = resolved.effective
    if (options.budget) {
      let decision
      try {
        decision = options.budget.before({ domain, batch: request.subsystem })
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw blocked(domain, reason)
      }
      if (decision.model) {
        const downgrade = policy.downgrade
        if (!downgrade || downgrade.status !== "ok") {
          throw blocked(domain, `audit budget downgrade to ${decision.model} is not usable: ${downgrade?.reason ?? "no downgrade policy"}`)
        }
        if (requireImage(domain) && !downgrade.effective.image) {
          throw blocked(domain, `audit budget downgrade to ${decision.model} cannot read images; domain ${domain} needs vision`)
        }
        model = downgrade.effective
      }
    }

    const egress = policy.egress.check({ provider: model.provider, model: model.model, vendor: model.vendor })
    if (!egress.ok) throw blocked(domain, egress.reason)

    const redacted = policy.egress.redact
      ? redactForEgress(request.prompt, secrets)
      : { text: request.prompt, redactions: 0, valueRedactions: 0, piiRedactions: 0 }
    const prompt = redacted.text

    const agent = agentFor(domain, model)
    const beforeUsage = agent.usage?.()
    const started = now()
    const output = await agent.analyze({ ...request, prompt })
    const elapsedMs = now() - started
    const afterUsage = agent.usage?.()
    const delta = usageDelta(beforeUsage, afterUsage)

    const current = stat(domain)
    current.calls += delta.calls
    current.tokens += delta.tokens
    current.costUsd += delta.costUsd
    current.elapsedMs += elapsedMs
    // `valueRedactions` already counts PII; adding `piiRedactions` again would double it.
    current.redactions += redacted.redactions + redacted.valueRedactions
    current.promptHash = hashPrompt(prompt)
    current.sliceHash = hashJson(request.slice)
    current.requirementHash = requirementsHash(request.requirements ?? [])
    current.model = model
    current.status = "ok"
    current.reason = undefined

    options.budget?.record({
      domain,
      batch: request.subsystem,
      costUsd: delta.costUsd,
      tokens: delta.tokens,
      elapsedMs,
    })
    return output
  }

  return {
    analyze: invoke,
    usage(): SemanticAgentUsage {
      let costUsd = 0
      let tokens = 0
      let calls = 0
      for (const value of stats.values()) {
        costUsd += value.costUsd
        tokens += value.tokens
        calls += value.calls
      }
      return {
        costUsd,
        tokens,
        calls,
        model: `${policy.report.provider}/${policy.report.model}`,
      }
    },
    policy(): AuditPolicySummary {
      return summary(policy, stats)
    },
  }
}

function usageDelta(
  before: SemanticAgentUsage | undefined,
  after: SemanticAgentUsage | undefined,
): { calls: number; tokens: number; costUsd: number } {
  return {
    calls: nonNegative((after?.calls ?? 0) - (before?.calls ?? 0)) || 1,
    tokens: nonNegative((after?.tokens ?? 0) - (before?.tokens ?? 0)),
    costUsd: nonNegative((after?.costUsd ?? 0) - (before?.costUsd ?? 0)),
  }
}

function requireImage(domain: string): boolean {
  return VISION_DOMAINS.includes(domain)
}

function identity(domain: string, role: AuditModelIdentity["role"], model: AuditModelRef, status: "ok" | "unchecked" = "ok", reason?: string, fallbackFrom?: string): AuditModelIdentity {
  return {
    domain,
    role,
    provider: model.provider,
    model: model.model,
    version: model.version,
    vendor: model.vendor,
    image: model.image,
    source: model.source,
    status,
    ...(reason ? { reason } : {}),
    ...(fallbackFrom ? { fallbackFrom } : {}),
  }
}

function summary(policy: AuditPolicy, stats: Map<string, DomainStats>): AuditPolicySummary {
  const models: AuditModelIdentity[] = [
    identity("default", "detector", policy.default.detector, policy.default.status, policy.default.reason),
  ]
  for (const domain of Object.values(policy.domains)) {
    const configured = policy.settings.domains[domain.domain] !== undefined
    const ran = stats.has(domain.domain)
    if (!configured && !ran && domain.status === "ok") continue
    models.push(identity(domain.domain, "specialist", domain.effective, domain.status, domain.reason, domain.fallback?.from))
    if (
      domain.domain !== "default" &&
      (domain.detector.provider !== domain.effective.provider || domain.detector.model !== domain.effective.model)
    ) {
      models.push(identity(domain.domain, "detector", domain.detector, domain.status, domain.reason))
    }
  }
  models.push(identity("default", "report", policy.report))
  const verifier = policy.verifier.model
    ? identity("default", "verifier", policy.verifier.model, policy.verifier.status === "ok" ? "ok" : "unchecked", policy.verifier.reason)
    : undefined

  const usage = usageRows(stats)
  const unchecked = uncheckedRows(policy, stats)

  const budget = policy.settings.budget
  const semantic = policy.settings.semantic
  return {
    regime: policy.egress.regime,
    egress: policy.egress.describe,
    limits: {
      ...(semantic?.max_tokens !== undefined ? { maxTokens: semantic.max_tokens } : {}),
      timeoutMs: semantic?.timeout_ms ?? DEFAULT_SEMANTIC_TIMEOUT_MS,
      retries: semantic?.retries ?? DEFAULT_SEMANTIC_RETRIES,
    },
    ...(budget ? { budget: describeBudget(budget) } : {}),
    models,
    usage,
    ...(verifier ? { verifier } : {}),
    problems: policy.problems,
    unchecked: dedupeUnchecked(unchecked),
  }
}

function usageRows(stats: Map<string, DomainStats>): AuditDomainUsage[] {
  return [...stats.entries()].map(([domain, value]) => ({
    domain,
    ...(value.model ? { provider: value.model.provider, model: value.model.model, version: value.model.version, image: value.model.image } : {}),
    calls: value.calls,
    tokens: value.tokens,
    costUsd: value.costUsd,
    elapsedMs: value.elapsedMs,
    ...(value.promptHash ? { promptHash: value.promptHash } : {}),
    ...(value.sliceHash ? { sliceHash: value.sliceHash } : {}),
    ...(value.requirementHash ? { requirementHash: value.requirementHash } : {}),
    redactions: value.redactions,
    status: value.status,
    ...(value.reason ? { reason: value.reason } : {}),
  }))
}

function uncheckedRows(policy: AuditPolicy, stats: Map<string, DomainStats>): Array<{ domain: string; reason: string }> {
  return [
    ...Object.values(policy.domains)
      .filter((domain) => domain.status === "unchecked")
      .map((domain) => ({ domain: domain.domain, reason: domain.reason ?? "unavailable" })),
    ...[...stats.entries()]
      .filter(([, value]) => value.status === "unchecked")
      .map(([domain, value]) => ({ domain, reason: value.reason ?? "unavailable" })),
  ]
}

function dedupeUnchecked(rows: Array<{ domain: string; reason: string }>): Array<{ domain: string; reason: string }> {
  const seen = new Set<string>()
  return rows.filter((row) => {
    const key = `${row.domain}\u0000${row.reason}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

