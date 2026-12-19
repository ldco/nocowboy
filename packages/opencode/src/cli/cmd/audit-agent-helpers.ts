import type { FullDeps } from "./audit-types"
import { errorText, parseJsonFile, resolveBaseline, resolvePath } from "./audit-cli-support"
import type { SemanticAgent } from "@/nocowboy/audit/semantic/runner"
import { createAttestedSemanticAgent } from "@/nocowboy/audit/semantic/pipeline"
import { loadSemanticSettings } from "@/nocowboy/audit/semantic/settings"
import {
  createLiveSemanticAgent,
  createLiveSemanticTransport,
  resolveSemanticSettings,
  type SemanticSettings,
} from "@/nocowboy/audit/semantic/live"
import { createLivePolicyAgent, loadAuditPolicy } from "@/nocowboy/audit/policy/live"
import { policyCacheIdentity } from "@/nocowboy/audit/policy/models"
import type { AuditPolicy } from "@/nocowboy/audit/policy/types"

type SemanticLimits = { maxSymbols?: number; maxEdges?: number }

interface ResolvedAuditAgent {
  agent: SemanticAgent
  limits?: SemanticLimits
  cache: { model: string }
}

type OptionalAgentFields = {
  ok?: boolean
  agent?: SemanticAgent
  limits?: SemanticLimits
  cache?: { model: string }
}

export function pickLimits(values: SemanticLimits): SemanticLimits | undefined {
  const limits: SemanticLimits = {}
  if (values.maxSymbols !== undefined) limits.maxSymbols = values.maxSymbols
  if (values.maxEdges !== undefined) limits.maxEdges = values.maxEdges
  return Object.keys(limits).length > 0 ? limits : undefined
}

function createPolicyAgent(root: string, policy: AuditPolicy): ResolvedAuditAgent {
  const semantic = policy.settings.semantic
  const limits = pickLimits({ maxSymbols: semantic?.max_symbols, maxEdges: semantic?.max_edges })
  return {
    agent: createLivePolicyAgent({ directory: root, policy }),
    ...(limits ? { limits } : {}),
    cache: { model: policyCacheIdentity(policy) },
  }
}

async function resolvePolicyAgent(root: string, deps: FullDeps): Promise<ResolvedAuditAgent | { error: string }> {
  const policy = deps.policy ?? (await loadAuditPolicy(root))
  if (policy.problems.length > 0) return { error: `audit: the audit model policy is invalid: ${policy.problems.join("; ")}` }
  return createPolicyAgent(root, policy)
}

export async function loadSemanticInputSettings(root: string, deps: FullDeps): Promise<SemanticSettings | undefined> {
  return deps.semanticSettings ?? (await (deps.loadSemanticSettings ?? loadSemanticSettings)(root))
}

export function createSemanticAgentFromSettings(root: string, deps: FullDeps, settings: SemanticSettings | undefined) {
  const resolved = resolveSemanticSettings(settings)
  const agent = createLiveSemanticAgent({
    ...(settings ? { settings } : {}),
    transport:
      deps.semanticTransport ??
      createLiveSemanticTransport({ directory: root, ...(settings ? { settings } : {}) }),
  })
  return { agent, resolved }
}

function createAttestedAgent(root: string, semanticOutput: string): ResolvedAuditAgent {
  const output = parseJsonFile(resolvePath(root, semanticOutput))
  return { agent: createAttestedSemanticAgent(output), cache: { model: "attested:offline" } }
}

export async function resolveAuditAgent(input: {
  root: string
  args: { semanticOutput?: string }
  deps: FullDeps
}): Promise<ResolvedAuditAgent | { error: string }> {
  if (input.args.semanticOutput) {
    try {
      return createAttestedAgent(input.root, input.args.semanticOutput)
    } catch (error) {
      return { error: `audit: cannot read the semantic verdicts: ${errorText(error)}` }
    }
  }
  try {
    if (!input.deps.semanticTransport) return await resolvePolicyAgent(input.root, input.deps)
    const settings = await loadSemanticInputSettings(input.root, input.deps)
    const { agent, resolved } = createSemanticAgentFromSettings(input.root, input.deps, settings)
    const limits = pickLimits(resolved)
    return {
      agent,
      ...(limits ? { limits } : {}),
      cache: { model: resolved.model ?? `agent:${resolved.agent}` },
    }
  } catch (error) {
    return { error: `audit: cannot start the agent audit: ${errorText(error)}` }
  }
}

export async function resolveOptionalAuditAgent(
  root: string,
  args: { audit?: boolean; semanticOutput?: string },
  deps: FullDeps,
) {
  if (args.audit === false) return { ok: true as const }
  const resolved = await resolveAuditAgent({ root, args, deps })
  if ("error" in resolved) return { ok: false as const, error: resolved.error }
  return {
    ok: true as const,
    agent: resolved.agent,
    ...(resolved.limits ? { limits: resolved.limits } : {}),
    cache: resolved.cache,
  }
}

export function diffWorkflowOptions(input: {
  root: string
  args: { language?: string; baseline?: string; seen?: string; gate?: boolean }
  changed: string[] | undefined
  resolved: OptionalAgentFields
}) {
  const { root, args, changed, resolved } = input
  return {
    root,
    mode: "diff" as const,
    ...(changed ? { changed } : {}),
    ...(args.language ? { language: args.language } : {}),
    ...(args.baseline ? { baselinePath: resolveBaseline(root, args.baseline) } : {}),
    ...(args.seen ? { seenPath: resolveBaseline(root, args.seen) } : {}),
    ...(args.gate ? { failOnUncoveredChanged: true } : {}),
    ...(resolved.agent
      ? {
          semantic: {
            agent: resolved.agent,
            ...(resolved.limits ?? {}),
            ...(resolved.cache ? { cache: resolved.cache } : {}),
          },
        }
      : {}),
  }
}
