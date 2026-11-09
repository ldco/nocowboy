/**
 * Report shape of the audit model policy.
 *
 * This module is intentionally dependency-free: the semantic agent, the
 * workflow report and the markdown renderer all carry these values, and a
 * shared vocabulary avoids each of them growing a private copy of the policy
 * report. It names data, not behaviour.
 */

/** One model resolved for a role, with the provenance needed to audit it. */
export interface AuditModelIdentity {
  /** Domain the role was resolved for (`default` for the unscoped detector). */
  domain: string
  role: "detector" | "specialist" | "report" | "verifier"
  provider: string
  /** Model id as registered by the provider. */
  model: string
  /** Catalog release date when models.dev knows it, otherwise the model id. */
  version: string
  /** Model family/vendor, aggregator-aware (see `modelVendor`). */
  vendor: string
  /** Image input is available to this model. */
  image: boolean
  /** `config`, `project`, `global`, `default` or `fallback`. */
  source: string
  /** `unchecked` means the role cannot run with this model; never silently clean. */
  status: "ok" | "unchecked"
  reason?: string
  /** Present when a fallback replaced the configured model. */
  fallbackFrom?: string
}

/** Spend and identity actually observed for one domain during the pass. */
export interface AuditDomainUsage {
  domain: string
  provider?: string
  model?: string
  version?: string
  image?: boolean
  calls?: number
  tokens?: number
  costUsd?: number
  elapsedMs?: number
  /** sha256 of the last prompt sent for this domain (after redaction). */
  promptHash?: string
  /** sha256 of the bounded graph slice the domain ran on. */
  sliceHash?: string
  /** sha256 of the requirement set the domain was given. */
  requirementHash?: string
  /** Number of prompt lines removed by the redactor before sending. */
  redactions?: number
  status: "ok" | "unchecked"
  reason?: string
}

/** The policy summary a run carries into its report. */
export interface AuditPolicySummary {
  /** `default` or `152-fz`. */
  regime: string
  /** Human-readable egress rule in force. */
  egress: string
  /** Human-readable budget rule in force. */
  budget?: string
  /** Enforced per-call limits. Temperature is absent: the audit pass never sets it. */
  limits?: { maxTokens?: number; timeoutMs?: number; retries?: number }
  /** Every resolved model, including roles that are unavailable. */
  models: AuditModelIdentity[]
  /** Per-domain spend and identity observed by the run. */
  usage: AuditDomainUsage[]
  verifier?: AuditModelIdentity
  /** Blocking configuration problems; a non-empty list means the policy is invalid. */
  problems: string[]
  /** Domains that cannot run, with the reason (never reported clean). */
  unchecked: Array<{ domain: string; reason: string }>
}
