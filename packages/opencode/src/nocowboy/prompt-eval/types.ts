/**
 * Shared types for the prompt eval harness.
 *
 * The harness measures two layers:
 *  - the static prompt composition (inventory): everything that is on disk or
 *    built from code and can be measured without a model;
 *  - the eval run (corpus + runner): tasks × models × metrics, where the model
 *    is an injected `ModelRunner`.
 *
 * Dynamic runtime context (memory, retrieved snippets, conversation history,
 * tool outputs, MCP tool descriptions) is not knowable statically. It is
 * recorded as `unavailable` with a reason instead of being estimated into a
 * number that would look authoritative and would be wrong.
 */

export type SourceCategory =
  | "provider"
  | "agent"
  | "identity"
  | "instructions"
  | "rules"
  | "tools"
  | "skills"
  | "mcp"
  | "memory"
  | "retrieved"
  | "conversation"
  | "tool_output"

type SourceStatus = "measured" | "budgeted" | "unavailable"

export interface PromptSource {
  /** Stable id, unique within an inventory. */
  id: string
  category: SourceCategory
  label: string
  /** Tokens when `measured`/`budgeted`; null when `unavailable`. */
  tokens: number | null
  status: SourceStatus
  /** Why a source is budgeted/unavailable, or how it was measured. */
  detail: string
}

export interface CategoryShare {
  category: SourceCategory
  tokens: number
  /** Fraction of the composition's measured tokens (0..1). */
  share: number
}

export interface Composition {
  /** Corpus key this composition serves, e.g. the prompt variant name. */
  key: string
  /** Provider prompt file the composition selects. */
  promptFile: string
  sources: PromptSource[]
  /** Sum of measured source tokens. */
  measuredTokens: number
  /**
   * Tokens that sit in front of the first unstable block and can therefore be
   * cached as a stable prefix: tools + provider prompt + identity + anchors +
   * instructions + rules + skills.
   */
  stableTokens: number
  /** Sum of budgeted (configured ceiling) source tokens. */
  budgetedTokens: number
  shares: CategoryShare[]
}

export interface Inventory {
  method: string
  /** Every model-specific provider prompt on disk. */
  prompts: PromptSource[]
  /** Every composition for the corpus models (and their prompt variants). */
  compositions: Composition[]
  /** Fully composed static text per composition key (used by the eval runner). */
  texts: Record<string, string>
  /** Dynamic categories that cannot be measured statically, with reasons. */
  unavailable: PromptSource[]
}

export interface EvalModelSpec {
  /** `provider/model` as used in reports. */
  id: string
  provider: string
  model: string
  /** Provider prompt variant selected for this model (`SystemPrompt.provider`). */
  promptVariant: string
  /** USD per 1M tokens. Sourced from the bundled models.dev snapshot. */
  cost: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
  }
  limit: {
    context: number
    output: number
  }
}

export interface EvalTaskSpec {
  id: string
  title: string
  /** Synthetic user request; its tokens are part of the measured input. */
  prompt: string
  /**
   * Capabilities the composed prompt must contain for the deterministic runner
   * to consider the task solvable. Grounded in real prompt text, so removing a
   * rule from the prompt actually fails the task.
   */
  requires: string[]
  /** Deterministic simulated output size on success. */
  outputTokens: number
}

export interface EvalOutcome {
  success: boolean
  testsPassed: boolean | null
  quality: number | null
  outputTokens: number
  wallTimeMs: number | null
  retries: number
  humanInterventions: number
  note?: string
}

export interface EvalRequest {
  model: EvalModelSpec
  task: EvalTaskSpec
  composition: Composition
  /** Full composed prompt text the runner can inspect. */
  promptText: string
}

export interface ModelRunner {
  /** Stable id written into the report. */
  id: string
  /** Human-readable description of what this runner measures. */
  describe: string
  run(request: EvalRequest): EvalOutcome | Promise<EvalOutcome>
}

export interface RunResult {
  model: string
  task: string
  success: boolean
  testsPassed: boolean | null
  quality: number | null
  inputTokens: number
  outputTokens: number
  /** Input tokens that sit in the stable prefix and can be cache reads. */
  cachedPrefixTokens: number
  costUsd: number
  wallTimeMs: number | null
  retries: number
  humanInterventions: number
  note?: string
}

export interface EvalSummary {
  runs: number
  successes: number
  successRate: number
  inputTokensPerSuccess: number
  outputTokensPerSuccess: number
  tokensPerSuccess: number
  /**
   * Tokens per success with cacheable prefix tokens weighted by the cache-read
   * price ratio (full-price-equivalent). Measures the token budget after prompt
   * caching without conflating raw and billed tokens.
   */
  effectiveTokensPerSuccess: number
  costPerSuccess: number
  cacheReadTokensPerSuccess: number
  retries: number
  humanInterventions: number
}

export interface EvalReport {
  version: number
  method: string
  runner: string
  createdAt: string
  inventory: {
    compositions: Composition[]
    promptCount: number
    promptTokens: number
  }
  models: string[]
  tasks: string[]
  runs: RunResult[]
  summary: EvalSummary
}

export interface GatePolicy {
  /** Max relative increase of tokens per successful task (0.05 = +5%). */
  maxTokenIncreaseRatio: number
  /** Max absolute drop of success rate, in percentage points. */
  maxSuccessDropPp: number
}

export interface GateCheck {
  name: string
  baseline: number
  candidate: number
  pass: boolean
  detail: string
  /** Reported but excluded from the pass/fail verdict. */
  informational?: boolean
}

export interface GateVerdict {
  pass: boolean
  policy: GatePolicy
  checks: GateCheck[]
  /** model/task pairs that passed in the baseline and fail now. */
  regressedTasks: string[]
}
