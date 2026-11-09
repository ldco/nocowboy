/**
 * Audit spend budget.
 *
 * An audit is a bounded expenditure, so the policy enforces a ceiling at four
 * scopes: the whole run, one domain, one batch (a routed cell), and one item
 * (one model call). The behaviour on exhaustion is explicit and never degrades
 * into a clean verdict:
 *
 *   - `skip`   — the call is refused; the cell becomes `unchecked`;
 *   - `abort`  — the call and every following call are refused; remaining cells
 *                are `unchecked`;
 *   - `downgrade` — the next call runs on `downgrade_model`; if the downgraded
 *                scope is still over budget, the call is refused (unchecked).
 *
 * Exhaustion therefore raises `AuditBudgetExceeded`, which the semantic runner
 * records as an unchecked reason. There is no code path from "no money" to
 * "clean".
 */

export interface AuditBudgetLimits {
  max_cost_usd?: number
  max_tokens?: number
  max_calls?: number
  wall_ms?: number
}

export interface AuditBudgetSettings {
  run?: AuditBudgetLimits
  domain?: AuditBudgetLimits
  batch?: AuditBudgetLimits
  item?: AuditBudgetLimits
  on_exceed?: "downgrade" | "abort" | "skip"
  downgrade_model?: string
}

export type BudgetScope = "run" | "domain" | "batch" | "item"

interface BudgetUsage {
  costUsd: number
  tokens: number
  calls: number
  elapsedMs: number
}

interface BudgetDecision {
  /** Model to use for this call instead of the domain model. */
  model?: string
  downgraded: boolean
}

export class AuditBudgetExceeded extends Error {
  readonly scope: BudgetScope
  readonly detail: string
  constructor(scope: BudgetScope, detail: string) {
    super(`audit budget exhausted (${scope}): ${detail}`)
    this.name = "AuditBudgetExceeded"
    this.scope = scope
    this.detail = detail
  }
}

const SCOPES: readonly BudgetScope[] = ["run", "domain", "batch", "item"]

function positive(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0
}

function fresh(): BudgetUsage {
  return { costUsd: 0, tokens: 0, calls: 0, elapsedMs: 0 }
}

function limitOf(limits: AuditBudgetLimits | undefined, scope: BudgetScope): string[] {
  const out: string[] = []
  if (!limits) return out
  for (const [name, value] of [
    ["max_cost_usd", limits.max_cost_usd],
    ["max_tokens", limits.max_tokens],
    ["max_calls", limits.max_calls],
    ["wall_ms", limits.wall_ms],
  ] as const) {
    if (value === undefined) continue
    if (!Number.isFinite(value) || value < 0) out.push(`audit.budget.${scope}.${name} must be a non-negative number, got ${value}`)
  }
  return out
}

/** Validate the budget block; invalid limits are refused, never clamped. */
export function validateBudget(settings: AuditBudgetSettings | undefined): string[] {
  const problems: string[] = []
  if (!settings) return problems
  for (const scope of SCOPES) problems.push(...limitOf(settings[scope], scope))
  if (settings.on_exceed === "downgrade" && !settings.downgrade_model) {
    problems.push("audit.budget.on_exceed is \"downgrade\" but audit.budget.downgrade_model is not set")
  }
  if (settings.downgrade_model !== undefined && !settings.downgrade_model.trim()) {
    problems.push("audit.budget.downgrade_model is empty")
  }
  return problems
}

/** One-line rule description; `undefined` when no scope has a limit. */
export function describeBudget(settings: AuditBudgetSettings | undefined): string | undefined {
  if (!settings) return undefined
  const parts: string[] = []
  for (const scope of SCOPES) {
    const limits = settings[scope]
    if (!limits) continue
    const text = [
      limits.max_cost_usd !== undefined ? `$${limits.max_cost_usd}` : undefined,
      limits.max_tokens !== undefined ? `${limits.max_tokens} token(s)` : undefined,
      limits.max_calls !== undefined ? `${limits.max_calls} call(s)` : undefined,
      limits.wall_ms !== undefined ? `${limits.wall_ms}ms` : undefined,
    ].filter((item): item is string => item !== undefined)
    if (text.length > 0) parts.push(`${scope}: ${text.join(", ")}`)
  }
  if (parts.length === 0) return undefined
  const onExceed = settings.on_exceed ?? "skip"
  return `${parts.join("; ")}; on_exceed: ${onExceed}${settings.downgrade_model ? ` → ${settings.downgrade_model}` : ""}`
}

interface AuditBudgetOptions {
  /** Wall clock; injectable so a test is deterministic. */
  now?: () => number
  /** Start time; defaults to `now()`. */
  startedAt?: number
}

/** The run's spend ledger. One instance per audit pass. */
export class AuditBudget {
  private readonly settings: AuditBudgetSettings
  private readonly now: () => number
  private readonly startedAt: number
  private readonly usage = new Map<string, BudgetUsage>()
  private readonly downgraded = new Set<string>()
  private _aborted = false

  constructor(settings: AuditBudgetSettings | undefined, options: AuditBudgetOptions = {}) {
    this.settings = settings ?? {}
    this.now = options.now ?? (() => Date.now())
    this.startedAt = options.startedAt ?? this.now()
  }

  get onExceed(): "downgrade" | "abort" | "skip" {
    return this.settings.on_exceed ?? "skip"
  }

  /** Refuse or downgrade a call before it is sent. */
  before(input: { domain: string; batch: string; item?: string }): BudgetDecision {
    if (this._aborted) throw new AuditBudgetExceeded("run", "the run was aborted by the budget")
    const keys = this.keys(input)
    for (const scope of SCOPES) {
      const detail = this.exceeded(scope, keys[scope])
      if (!detail) continue
      if (this.onExceed === "abort") {
        this._aborted = true
        throw new AuditBudgetExceeded(scope, detail)
      }
      if (this.onExceed === "downgrade" && this.settings.downgrade_model) {
        const identity = `${scope}\u0000${keys[scope]}`
        if (!this.downgraded.has(identity)) {
          this.downgraded.add(identity)
          return { model: this.settings.downgrade_model, downgraded: true }
        }
      }
      throw new AuditBudgetExceeded(scope, detail)
    }
    return { downgraded: false }
  }

  /** Record the measured spend of a completed call. */
  record(input: {
    domain: string
    batch: string
    item?: string
    costUsd?: number
    tokens?: number
    elapsedMs?: number
  }): void {
    const keys = this.keys(input)
    const cost = positive(input.costUsd)
    const tokens = Math.round(positive(input.tokens))
    const elapsed = positive(input.elapsedMs)
    for (const scope of SCOPES) {
      const current = this.usage.get(keys[scope]) ?? fresh()
      current.costUsd += cost
      current.tokens += tokens
      current.calls += 1
      current.elapsedMs += elapsed
      this.usage.set(keys[scope], current)
    }
  }

  /** Usage of one scope key, for the report/tests. */
  get(scope: BudgetScope, input: { domain: string; batch: string; item?: string }): BudgetUsage {
    return { ...(this.usage.get(this.keys(input)[scope]) ?? fresh()) }
  }

  private keys(input: { domain: string; batch: string; item?: string }): Record<BudgetScope, string> {
    const domain = `domain\u0000${input.domain}`
    const batch = `batch\u0000${input.domain}\u0000${input.batch}`
    return {
      run: "run",
      domain,
      batch,
      item: `item\u0000${input.domain}\u0000${input.batch}\u0000${input.item ?? ""}`,
    }
  }

  private exceeded(scope: BudgetScope, key: string): string | undefined {
    const limits = this.settings[scope]
    if (!limits) return undefined
    const used = this.usage.get(key) ?? fresh()
    const wall = scope === "run" ? this.now() - this.startedAt : used.elapsedMs
    if (limits.max_cost_usd !== undefined && used.costUsd >= limits.max_cost_usd) {
      return `cost $${used.costUsd.toFixed(4)} reached max_cost_usd $${limits.max_cost_usd}`
    }
    if (limits.max_tokens !== undefined && used.tokens >= limits.max_tokens) {
      return `${used.tokens} token(s) reached max_tokens ${limits.max_tokens}`
    }
    if (limits.max_calls !== undefined && used.calls >= limits.max_calls) {
      return `${used.calls} call(s) reached max_calls ${limits.max_calls}`
    }
    if (limits.wall_ms !== undefined && wall >= limits.wall_ms) {
      return `${Math.round(wall)}ms reached wall_ms ${limits.wall_ms}`
    }
    return undefined
  }
}
