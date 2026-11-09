/**
 * Audit model policy types.
 *
 * The policy answers four questions for the audit agents and nothing else:
 * which model plays each role per domain, whether that model may be sent the
 * audited bytes (egress/152-ФЗ), how much the run may spend, and what identity
 * the report must record. Configuration and defaults live in `nocowboy.json`;
 * this module never invents a model name.
 */

import type { NoCowboyModelAuthority } from "@/nocowboy/config/model-authority"
import type { AuditBudgetSettings } from "./budget"
import type { EgressPolicy, AuditEgressSettings } from "./egress"
import type { AuditPolicyConfig, AuditPolicySettings } from "./settings"

/** A model resolved for one role, with everything the report has to name. */
export interface AuditModelRef {
  provider: string
  model: string
  /** Catalog release date when known; the model id otherwise. */
  version: string
  /** Model family/vendor, aggregator-aware. */
  vendor: string
  image: boolean
  /** Where the choice came from: explicit audit config or the model authority. */
  source: "config" | NoCowboyModelAuthority.Source | "fallback"
}

export interface AuditFallback {
  from: string
  to: string
  reason: string
}

/** One domain's resolved roles. `effective` is the model the router uses. */
export interface AuditDomainPolicy {
  domain: string
  detector: AuditModelRef
  specialist: AuditModelRef
  effective: AuditModelRef
  status: "ok" | "unchecked"
  reason?: string
  fallback?: AuditFallback
}

export interface AuditVerifierPolicy {
  model?: AuditModelRef
  status: "ok" | "unavailable"
  reason?: string
}

/** The resolved, runnable policy. */
export interface AuditPolicy {
  /** Every audit domain, keyed by id. */
  domains: Record<string, AuditDomainPolicy>
  /** Unscoped detector used by a cell with no routed domain. */
  default: AuditDomainPolicy
  verifier: AuditVerifierPolicy
  report: AuditModelRef
  egress: EgressPolicy
  budget: AuditBudgetSettings
  /** Model used when the budget downgrades a call; refused when it cannot serve. */
  downgrade?: AuditDomainPolicy
  /** Blocking configuration problems. A non-empty list refuses the run. */
  problems: string[]
  hidePromptTrainingModels: boolean
  settings: AuditPolicySettings
}

export type { AuditEgressSettings, AuditPolicyConfig }
