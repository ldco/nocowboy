/**
 * Resolve the audit model policy from configuration.
 *
 * The effective model is never invented here: domain overrides come from
 * `audit.domains.<domain>`, the shared detector from `audit.semantic`, and the
 * remaining roles from the model authority (`agent.<name>.model` >
 * global/top-level `model` > the one built-in default). Each resolved model is
 * then checked against the catalog (availability, vision) and the egress rule.
 *
 * Non-negotiable rules encoded below:
 *
 *   - a visual-audit domain (ui-ux, design) must resolve to an image-capable
 *     model; a text-only model, including `deepseek-v4-pro`, is refused;
 *   - the verifier must be a different model AND a different vendor from every
 *     detector it verifies; otherwise verification is `unavailable`;
 *   - an unavailable model falls back only to an explicitly configured
 *     fallback model; with none, the domain is `unchecked`, never clean;
 *   - a denied egress target is `unchecked`, never clean.
 */

import { NoCowboyModelAuthority } from "@/nocowboy/config/model-authority"
import { AUDIT_DOMAINS } from "../routing/domains"
import { validateBudget, type AuditBudgetSettings } from "./budget"
import { NO_CAPABILITIES, type CapabilitySource, type ModelCapability } from "./capability"
import { DEFAULT_AUDIT_DETECTOR_AGENT, DEFAULT_AUDIT_VERIFIER_AGENT, VISION_DOMAINS } from "./defaults"
import { resolveEgress, type EgressPolicy } from "./egress"
import { modelVendor, normalizeModel } from "./model-identity"
import { auditPolicySettingsFromConfig } from "./settings"
import type {
  AuditDomainPolicy,
  AuditFallback,
  AuditModelRef,
  AuditPolicy,
  AuditPolicyConfig,
  AuditVerifierPolicy,
} from "./types"

export interface ResolvePolicyInput {
  /** Merged config: project over global. */
  effective: AuditPolicyConfig
  /** Global layer, used only to attribute a model's source. */
  global?: AuditPolicyConfig
  /** Runtime capability table. Tests pass a static one. */
  capabilities?: CapabilitySource
}

type Base = { providerID: string; modelID: string; source: AuditModelRef["source"] }

function format(base: Base): string {
  return `${base.providerID}/${base.modelID}`
}

function refOf(base: Base, capability: ModelCapability | undefined): AuditModelRef {
  return {
    provider: base.providerID,
    model: base.modelID,
    version: capability?.version ?? base.modelID,
    vendor: modelVendor(format(base)),
    image: capability?.image === true,
    source: base.source,
  }
}

function parseBase(value: string | undefined, source: AuditModelRef["source"]): Base | undefined {
  const ref = NoCowboyModelAuthority.parse(value)
  return ref ? { providerID: ref.providerID, modelID: ref.modelID, source } : undefined
}

function agentModelConfig(
  config: AuditPolicyConfig,
  agent: string,
  key: "model" | "fallback_model",
): string | undefined {
  const value = config.agent?.[agent]?.[key]
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function authorityBase(input: {
  agent: string
  effective: AuditPolicyConfig
  global: AuditPolicyConfig
}): Base | undefined {
  const resolved = NoCowboyModelAuthority.resolve({
    agent: input.agent,
    effective: input.effective,
    global: input.global,
  })
  return { providerID: resolved.providerID, modelID: resolved.modelID, source: resolved.source }
}

interface Selection {
  status: "ok"
  ref: AuditModelRef
  capability?: ModelCapability
  fallback?: AuditFallback
}

interface SelectionFailure {
  status: "unchecked"
  reason: string
  /** Best-effort identity of what was configured. */
  ref: AuditModelRef
}

function select(input: {
  base: Base
  fallbacks: readonly string[]
  requireImage: boolean
  domain: string
  egress: EgressPolicy
  capabilities: CapabilitySource
}): Selection | SelectionFailure {
  const candidates: Array<{ base: Base; reason?: string }> = [{ base: input.base }]
  for (const value of input.fallbacks) {
    const parsed = parseBase(value, "fallback")
    if (parsed) candidates.push({ base: parsed })
  }

  const reasons: string[] = []
  for (const [index, candidate] of candidates.entries()) {
    const capability = input.capabilities({ providerID: candidate.base.providerID, modelID: candidate.base.modelID })
    const ref = refOf(candidate.base, capability)
    if (!capability) {
      reasons.push(
        index === 0
          ? `model-unavailable: ${format(candidate.base)} is not in the provider catalog; configure the model or set a fallback_model`
          : `model-unavailable: fallback ${format(candidate.base)} is not in the provider catalog`,
      )
      continue
    }
    if (input.requireImage && !capability.image) {
      reasons.push(
        index === 0
          ? `vision-required: ${format(candidate.base)} cannot read images; domain ${input.domain} needs a vision-capable model`
          : `vision-required: fallback ${format(candidate.base)} cannot read images; domain ${input.domain} needs a vision-capable model`,
      )
      continue
    }
    const decision = input.egress.check({ provider: ref.provider, model: ref.model, vendor: ref.vendor }, capability)
    if (!decision.ok) {
      reasons.push(decision.reason)
      continue
    }
    const fallback: AuditFallback | undefined =
      index > 0
        ? {
            from: format(input.base),
            to: format(candidate.base),
            reason: reasons[0] ?? "fallback",
          }
        : undefined
    return { status: "ok", ref, capability, ...(fallback ? { fallback } : {}) }
  }

  const first = candidates.at(0)?.base ?? input.base
  return {
    status: "unchecked",
    reason: reasons.join("; ") || `model-unavailable: ${format(first)} is not usable`,
    ref: refOf(first, input.capabilities({ providerID: first.providerID, modelID: first.modelID })),
  }
}

/** Resolve one domain's detector and effective (specialist) model. */
function resolveDomain(input: {
  domain: string
  settings: ReturnType<typeof auditPolicySettingsFromConfig>
  effective: AuditPolicyConfig
  global: AuditPolicyConfig
  egress: EgressPolicy
  capabilities: CapabilitySource
}): AuditDomainPolicy {
  const domainSettings = input.settings.domains[input.domain]
  const agent = domainSettings?.agent ?? input.settings.semantic?.agent ?? DEFAULT_AUDIT_DETECTOR_AGENT
  const explicit = domainSettings?.model ?? input.settings.semantic?.model
  const base = explicit
    ? parseBase(explicit, "config")
    : authorityBase({ agent, effective: input.effective, global: input.global })
  if (!base) {
    const ref: AuditModelRef = {
      provider: "unknown",
      model: "unknown",
      version: "unknown",
      vendor: "unknown",
      image: false,
      source: "config",
    }
    return {
      domain: input.domain,
      detector: ref,
      specialist: ref,
      effective: ref,
      status: "unchecked",
      reason: `no detector model for domain ${input.domain}: set audit.domains.${input.domain}.model or audit.semantic.model`,
    }
  }

  const fallbacks = [
    domainSettings?.fallback_model,
    agentModelConfig(input.effective, agent, "fallback_model"),
  ].filter((value): value is string => value !== undefined)

  const detector = select({
    base,
    fallbacks,
    requireImage: false,
    domain: input.domain,
    egress: input.egress,
    capabilities: input.capabilities,
  })

  const specialistBase: Base =
    parseBase(domainSettings?.specialist_model, "config") ??
    (detector.status === "ok"
      ? { providerID: detector.ref.provider, modelID: detector.ref.model, source: detector.ref.source }
      : base)
  const specialist = select({
    base: specialistBase,
    fallbacks,
    requireImage: VISION_DOMAINS.includes(input.domain),
    domain: input.domain,
    egress: input.egress,
    capabilities: input.capabilities,
  })

  // A fallback on either role is part of the answer: the report must be able to
  // say the detector moved off the configured model even when the specialist
  // inherited the fallback model as its default.
  const fallback =
    specialist.status === "ok"
      ? (specialist.fallback ?? (detector.status === "ok" ? detector.fallback : undefined))
      : undefined
  return {
    domain: input.domain,
    detector: detector.ref,
    specialist: specialist.ref,
    effective: specialist.ref,
    ...(specialist.status === "ok"
      ? { status: "ok" as const, ...(fallback ? { fallback } : {}) }
      : { status: "unchecked" as const, reason: specialist.reason }),
  }
}

/** Resolve the independent verifier. It must differ from every detector. */
function resolveVerifier(input: {
  settings: ReturnType<typeof auditPolicySettingsFromConfig>
  effective: AuditPolicyConfig
  global: AuditPolicyConfig
  egress: EgressPolicy
  capabilities: CapabilitySource
  domains: Record<string, AuditDomainPolicy>
}): AuditVerifierPolicy {
  const explicit = input.settings.verify?.model
  const agent = input.settings.verify?.agent ?? DEFAULT_AUDIT_VERIFIER_AGENT
  const base = explicit ? parseBase(explicit, "config") : authorityBase({ agent, effective: input.effective, global: input.global })
  if (!base) {
    return { status: "unavailable", reason: "no verifier model could be resolved; set audit.verify.model" }
  }
  const capability = input.capabilities({ providerID: base.providerID, modelID: base.modelID })
  const ref = refOf(base, capability)
  if (!capability) {
    return {
      status: "unavailable",
      model: ref,
      reason: `model-unavailable: verifier ${format(base)} is not in the provider catalog`,
    }
  }
  const decision = input.egress.check({ provider: ref.provider, model: ref.model, vendor: ref.vendor }, capability)
  if (!decision.ok) return { status: "unavailable", model: ref, reason: decision.reason }

  const verifierID = normalizeModel(format(base))
  for (const domain of Object.values(input.domains)) {
    if (domain.status !== "ok") continue
    for (const candidate of [domain.detector, domain.effective]) {
      if (normalizeModel(`${candidate.provider}/${candidate.model}`) === verifierID) {
        return {
          status: "unavailable",
          model: ref,
          reason: `verifier model ${format(base)} matches the detector for domain ${domain.domain}; set audit.verify.model to an independent model`,
        }
      }
      if (candidate.vendor && ref.vendor && candidate.vendor === ref.vendor) {
        return {
          status: "unavailable",
          model: ref,
          reason: `verifier vendor ${ref.vendor} matches the detector vendor for domain ${domain.domain}; set audit.verify.model to a different vendor`,
        }
      }
    }
  }
  return { status: "ok", model: ref }
}

function resolveReport(input: {
  settings: ReturnType<typeof auditPolicySettingsFromConfig>
  effective: AuditPolicyConfig
  global: AuditPolicyConfig
  capabilities: CapabilitySource
  fallback: AuditModelRef
}): AuditModelRef {
  const explicit = input.settings.report?.model
  if (explicit) {
    const base = parseBase(explicit, "config")
    if (base) return refOf(base, input.capabilities({ providerID: base.providerID, modelID: base.modelID }))
  }
  return input.fallback
}

/** Fold the legacy `audit.semantic` per-pass caps into the run budget. */
function effectiveBudget(settings: ReturnType<typeof auditPolicySettingsFromConfig>): AuditBudgetSettings | undefined {
  const base = settings.budget ? { ...settings.budget } : undefined
  const cost = settings.semantic?.max_cost_usd
  const tokens = settings.semantic?.max_tokens
  if (cost === undefined && tokens === undefined) return base
  const run = { ...(base?.run ?? {}) }
  if (run.max_cost_usd === undefined && cost !== undefined) run.max_cost_usd = cost
  if (run.max_tokens === undefined && tokens !== undefined) run.max_tokens = tokens
  return { ...(base ?? {}), run }
}

function resolveDowngrade(input: {
  budget: AuditBudgetSettings | undefined
  egress: EgressPolicy
  capabilities: CapabilitySource
}): AuditDomainPolicy | undefined {
  const value = input.budget?.downgrade_model
  if (!value) return undefined
  const base = parseBase(value, "config")
  if (!base) return undefined
  const selection = select({
    base,
    fallbacks: [],
    requireImage: false,
    domain: "downgrade",
    egress: input.egress,
    capabilities: input.capabilities,
  })
  return {
    domain: "downgrade",
    detector: selection.ref,
    specialist: selection.ref,
    effective: selection.ref,
    ...(selection.status === "ok" ? { status: "ok" as const } : { status: "unchecked" as const, reason: selection.reason }),
  }
}

/**
 * Cache identity: any change to the model matrix or to the bytes sent to it
 * invalidates cached answers. Redaction is part of the identity because
 * disabling it changes the prompt the provider saw.
 */
export function policyCacheIdentity(policy: AuditPolicy): string {
  const domains = Object.values(policy.domains)
    .map((domain) => `${domain.domain}=${domain.effective.provider}/${domain.effective.model}:${domain.status}`)
    .sort()
  return JSON.stringify([
    "policy",
    domains,
    policy.report.provider + "/" + policy.report.model,
    policy.egress.regime,
    policy.egress.redact,
    policy.egress.denyPromptTraining,
  ])
}

/** Resolve the whole policy. Pure: config in, policy out. */
export function resolveAuditPolicy(input: ResolvePolicyInput): AuditPolicy {
  const effective = input.effective
  const global = input.global ?? { ...effective }
  const settings = auditPolicySettingsFromConfig(effective)
  const budget = effectiveBudget(settings)
  const problems = [...validateBudget(budget)]
  const capabilities = input.capabilities ?? NO_CAPABILITIES
  const egress = resolveEgress(settings.egress, { denyPromptTraining: settings.hidePromptTrainingModels })

  const known = new Set<string>(AUDIT_DOMAINS)
  for (const domain of Object.keys(settings.domains)) {
    if (!known.has(domain)) problems.push(`audit.domains.${domain} is not an audit domain (known: ${AUDIT_DOMAINS.join(", ")})`)
  }
  for (const [domain, value] of Object.entries(settings.domains)) {
    if (value.model !== undefined && !NoCowboyModelAuthority.parse(value.model)) {
      problems.push(`audit.domains.${domain}.model is not provider/model: ${value.model}`)
    }
    if (value.specialist_model !== undefined && !NoCowboyModelAuthority.parse(value.specialist_model)) {
      problems.push(`audit.domains.${domain}.specialist_model is not provider/model: ${value.specialist_model}`)
    }
    if (value.fallback_model !== undefined && !NoCowboyModelAuthority.parse(value.fallback_model)) {
      problems.push(`audit.domains.${domain}.fallback_model is not provider/model: ${value.fallback_model}`)
    }
  }
  if (settings.semantic?.model !== undefined && !NoCowboyModelAuthority.parse(settings.semantic.model)) {
    problems.push(`audit.semantic.model is not provider/model: ${settings.semantic.model}`)
  }
  if (settings.verify?.model !== undefined && !NoCowboyModelAuthority.parse(settings.verify.model)) {
    problems.push(`audit.verify.model is not provider/model: ${settings.verify.model}`)
  }
  if (settings.report?.model !== undefined && !NoCowboyModelAuthority.parse(settings.report.model)) {
    problems.push(`audit.report.model is not provider/model: ${settings.report.model}`)
  }
  if (egress.regime === "152-fz" && egress.domestic.length === 0) {
    problems.push(
      "audit.egress.regime is 152-fz but audit.egress.domestic_providers is empty; every provider would be treated as foreign egress",
    )
  }

  const domains: Record<string, AuditDomainPolicy> = {}
  for (const domain of AUDIT_DOMAINS) {
    domains[domain] = resolveDomain({ domain, settings, effective, global, egress, capabilities })
  }
  // Unscoped detector: the same chain, reported under `default`.
  const defaultDetector = resolveDomain({ domain: "default", settings, effective, global, egress, capabilities })
  const report = resolveReport({ settings, effective, global, capabilities, fallback: defaultDetector.effective })
  const verifier = resolveVerifier({ settings, effective, global, egress, capabilities, domains })

  const downgrade = resolveDowngrade({ budget, egress, capabilities })
  return {
    domains,
    default: defaultDetector,
    verifier,
    report,
    egress,
    budget: budget ?? {},
    ...(downgrade ? { downgrade } : {}),
    problems,
    hidePromptTrainingModels: settings.hidePromptTrainingModels,
    settings,
  }
}

