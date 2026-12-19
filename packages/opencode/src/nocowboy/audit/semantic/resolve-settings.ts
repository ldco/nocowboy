/**
 * Semantic audit settings: schema, validation and resolved defaults.
 *
 * Validation refuses an invalid value instead of clamping it. The live agent,
 * the CLI and the tests share this one resolver so a bad setting fails the same
 * way everywhere.
 */

import {
  DEFAULT_AUDIT_DETECTOR_AGENT,
  DEFAULT_SEMANTIC_RETRIES,
  DEFAULT_SEMANTIC_TIMEOUT_MS,
} from "../policy/defaults"

const MAX_SEMANTIC_TIMEOUT_MS = 900_000
const MAX_SEMANTIC_RETRIES = 10
const DEFAULT_SEMANTIC_AGENT = DEFAULT_AUDIT_DETECTOR_AGENT

/** `audit.semantic` settings from `nocowboy.json`. */
export interface SemanticSettings {
  /** `provider/model`; defaults to the project's configured model. */
  model?: string
  /** Agent whose model/options back the pass; defaults to `reviewer`. */
  agent?: string
  /** Per-subsystem timeout in milliseconds (default 180000). */
  timeout_ms?: number
  /** Retries after a failed attempt (default 1). */
  retries?: number
  /** Cumulative USD ceiling for the whole semantic pass. */
  max_cost_usd?: number
  /** Cumulative token ceiling for the whole semantic pass. */
  max_tokens?: number
  /** Slice symbol cap; defaults to the slice default. */
  max_symbols?: number
  /** Slice edge cap; defaults to the slice default. */
  max_edges?: number
}

/** Normalized, fully-defaulted settings used by the live agent. */
export interface ResolvedSemanticSettings {
  model?: string
  agent: string
  timeoutMs: number
  retries: number
  maxCostUsd?: number
  maxTokens?: number
  maxSymbols?: number
  maxEdges?: number
}

export class SemanticSettingsError extends Error {
  readonly problems: string[]
  constructor(problems: readonly string[]) {
    super(`invalid audit.semantic configuration: ${problems.join("; ")}`)
    this.name = "SemanticSettingsError"
    this.problems = [...problems]
  }
}

function checkTimeout(value: number, problems: string[]): void {
  if (!Number.isInteger(value) || value <= 0 || value > MAX_SEMANTIC_TIMEOUT_MS) {
    problems.push(`timeout_ms must be an integer between 1 and ${MAX_SEMANTIC_TIMEOUT_MS}, got ${value}`)
  }
}

function checkRetries(value: number, problems: string[]): void {
  if (!Number.isInteger(value) || value < 0 || value > MAX_SEMANTIC_RETRIES) {
    problems.push(`retries must be an integer between 0 and ${MAX_SEMANTIC_RETRIES}, got ${value}`)
  }
}

function checkNonNegative(name: string, value: number | undefined, problems: string[]): void {
  if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
    problems.push(`${name} must be a non-negative number, got ${value}`)
  }
}

function checkPositiveInteger(name: string, value: number | undefined, problems: string[]): void {
  if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
    problems.push(`${name} must be a positive integer, got ${value}`)
  }
}

function buildResolved(
  settings: SemanticSettings | undefined,
  timeoutMs: number,
  retries: number,
): ResolvedSemanticSettings {
  return {
    ...(settings?.model ? { model: settings.model } : {}),
    agent: settings?.agent ?? DEFAULT_SEMANTIC_AGENT,
    timeoutMs,
    retries,
    ...(settings?.max_cost_usd !== undefined ? { maxCostUsd: settings.max_cost_usd } : {}),
    ...(settings?.max_tokens !== undefined ? { maxTokens: settings.max_tokens } : {}),
    ...(settings?.max_symbols !== undefined ? { maxSymbols: settings.max_symbols } : {}),
    ...(settings?.max_edges !== undefined ? { maxEdges: settings.max_edges } : {}),
  }
}

/** Validate and default the settings; an invalid value is refused, never clamped silently. */
export function resolveSemanticSettings(settings: SemanticSettings | undefined): ResolvedSemanticSettings {
  const problems: string[] = []
  const timeout = settings?.timeout_ms ?? DEFAULT_SEMANTIC_TIMEOUT_MS
  const retries = settings?.retries ?? DEFAULT_SEMANTIC_RETRIES
  checkTimeout(timeout, problems)
  checkRetries(retries, problems)
  checkNonNegative("max_cost_usd", settings?.max_cost_usd, problems)
  checkPositiveInteger("max_tokens", settings?.max_tokens, problems)
  checkPositiveInteger("max_symbols", settings?.max_symbols, problems)
  checkPositiveInteger("max_edges", settings?.max_edges, problems)
  if (problems.length > 0) throw new SemanticSettingsError(problems)
  return buildResolved(settings, timeout, retries)
}
