/**
 * `audit.*` settings the model policy reads.
 *
 * Pure: it takes the already-resolved config views and returns normalized
 * settings. The effective model itself is not resolved here — that is the job
 * of `nocowboy/config/model-authority.ts`, which this policy must not
 * duplicate. This module only names which keys exist and which values are
 * usable.
 */

import type { AuditBudgetSettings } from "./budget"
import type { AuditEgressSettings } from "./egress"

/**
 * The config views the policy reads. Structural, so tests build them directly.
 * It lives here (not in `types.ts`) because the settings reader owns the shape
 * it parses, and `types.ts` re-exports it; keeping it in `types.ts` made the two
 * modules import each other.
 */
export interface AuditPolicyConfig {
  audit?: {
    domains?: Record<string, unknown>
    semantic?: { agent?: unknown; model?: unknown; timeout_ms?: unknown; retries?: unknown; max_cost_usd?: unknown; max_tokens?: unknown }
    verify?: { agent?: unknown; model?: unknown }
    report?: { agent?: unknown; model?: unknown }
    egress?: unknown
    budget?: unknown
  }
  agent?: Record<string, { model?: unknown; fallback_model?: unknown } | undefined>
  model?: unknown
  hide_prompt_training_models?: unknown
}

export interface AuditDomainSettings {
  /** Detector/analyst model for this domain (`provider/model`). */
  model?: string
  /** Optional specialist model; defaults to the detector. */
  specialist_model?: string
  /** Model used when the primary model is unavailable or cannot read images. */
  fallback_model?: string
  /** Agent whose model backs the detector for this domain. */
  agent?: string
}

interface AuditSemanticSettingsView {
  agent?: string
  model?: string
  timeout_ms?: number
  retries?: number
  max_cost_usd?: number
  max_tokens?: number
  max_symbols?: number
  max_edges?: number
}

interface AuditVerifySettingsView {
  agent?: string
  model?: string
}

interface AuditReportSettingsView {
  agent?: string
  model?: string
}

export interface AuditPolicySettings {
  domains: Record<string, AuditDomainSettings>
  semantic?: AuditSemanticSettingsView
  verify?: AuditVerifySettingsView
  report?: AuditReportSettingsView
  egress?: AuditEgressSettings
  budget?: AuditBudgetSettings
  /** Models that may train on prompts are excluded when this is true. */
  hidePromptTrainingModels: boolean
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function domainSettings(value: unknown): AuditDomainSettings | undefined {
  const raw = record(value)
  if (!raw) return undefined
  const settings: AuditDomainSettings = {}
  const model = text(raw.model)
  if (model) settings.model = model
  const specialist = text(raw.specialist_model)
  if (specialist) settings.specialist_model = specialist
  const fallback = text(raw.fallback_model)
  if (fallback) settings.fallback_model = fallback
  const agent = text(raw.agent)
  if (agent) settings.agent = agent
  return Object.keys(settings).length > 0 ? settings : undefined
}

function budgetLimits(value: unknown): AuditBudgetSettings["run"] | undefined {
  const raw = record(value)
  if (!raw) return undefined
  const limits: NonNullable<AuditBudgetSettings["run"]> = {}
  const cost = finite(raw.max_cost_usd)
  if (cost !== undefined) limits.max_cost_usd = cost
  const tokens = finite(raw.max_tokens)
  if (tokens !== undefined) limits.max_tokens = tokens
  const calls = finite(raw.max_calls)
  if (calls !== undefined) limits.max_calls = calls
  const wall = finite(raw.wall_ms)
  if (wall !== undefined) limits.wall_ms = wall
  return Object.keys(limits).length > 0 ? limits : undefined
}

function budgetSettings(value: unknown): AuditBudgetSettings | undefined {
  const raw = record(value)
  if (!raw) return undefined
  const settings: AuditBudgetSettings = {}
  for (const scope of ["run", "domain", "batch", "item"] as const) {
    const limits = budgetLimits(raw[scope])
    if (limits) settings[scope] = limits
  }
  const exceed = raw.on_exceed
  if (exceed === "downgrade" || exceed === "abort" || exceed === "skip") settings.on_exceed = exceed
  const downgrade = text(raw.downgrade_model)
  if (downgrade) settings.downgrade_model = downgrade
  return Object.keys(settings).length > 0 ? settings : undefined
}

function egressSettings(value: unknown): AuditEgressSettings | undefined {
  const raw = record(value)
  if (!raw) return undefined
  const settings: AuditEgressSettings = {}
  if (raw.regime === "default" || raw.regime === "152-fz") settings.regime = raw.regime
  for (const key of ["allow_providers", "deny_providers", "domestic_providers"] as const) {
    const list = raw[key]
    if (!Array.isArray(list)) continue
    const items = list.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim())
    if (items.length > 0) settings[key] = items
  }
  if (typeof raw.redact === "boolean") settings.redact = raw.redact
  return Object.keys(settings).length > 0 ? settings : undefined
}

function section(value: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  const raw = record(value)
  if (!raw) return undefined
  const out: Record<string, unknown> = {}
  for (const key of keys) if (raw[key] !== undefined) out[key] = raw[key]
  return Object.keys(out).length > 0 ? out : undefined
}

/** Read and normalize the `audit` section of a resolved config. */
export function auditPolicySettingsFromConfig(config: AuditPolicyConfig): AuditPolicySettings {
  const audit = record(config.audit)
  const domains: Record<string, AuditDomainSettings> = {}
  const rawDomains = record(audit?.domains)
  for (const [name, value] of Object.entries(rawDomains ?? {})) {
    const settings = domainSettings(value)
    if (settings) domains[name.trim()] = settings
  }

  const semantic = section(audit?.semantic, [
    "agent",
    "model",
    "timeout_ms",
    "retries",
    "max_cost_usd",
    "max_tokens",
    "max_symbols",
    "max_edges",
  ])
  const verify = section(audit?.verify, ["agent", "model"])
  const report = section(audit?.report, ["agent", "model"])

  const egress = egressSettings(audit?.egress)
  const budget = budgetSettings(audit?.budget)
  return {
    domains,
    ...(semantic ? { semantic: semantic as AuditSemanticSettingsView } : {}),
    ...(verify ? { verify: verify as AuditVerifySettingsView } : {}),
    ...(report ? { report: report as AuditReportSettingsView } : {}),
    ...(egress ? { egress } : {}),
    ...(budget ? { budget } : {}),
    hidePromptTrainingModels: config.hide_prompt_training_models === true,
  }
}
