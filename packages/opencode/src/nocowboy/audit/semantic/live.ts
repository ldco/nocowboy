/**
 * Live semantic agent: the production seam between the semantic pipeline and a
 * model session.
 *
 * `runner.ts` owns the contract and `pipeline.ts` owns the coverage ledger. This
 * module answers one question: how does a production run turn a rendered prompt
 * into structured claims without a human-produced verdict file?
 *
 * The model call itself sits behind `SemanticTransport`. Tests inject a
 * deterministic (or failing) transport, so no network is ever touched there. The
 * real transport (`createLiveSemanticTransport`) resolves the configured model,
 * streams one tool-less completion inside the project instance and reports the
 * provider cost. The agent layer above it enforces the operational budget:
 * per-call timeouts, bounded retries and a cumulative USD ceiling.
 *
 * An empty, malformed or non-JSON answer is deliberately returned as raw text.
 * The runner's `extractClaims` then reports the subsystem `unchecked`; a
 * semantic pass never degrades an unusable answer into `clean`.
 */

import type { LanguageModelUsage } from "ai"
import { Effect } from "effect"
import * as Stream from "effect/Stream"
import { Agent } from "@/agent/agent"
import { Identifier } from "@/id/id"
import { NoCowboyModelAuthority } from "@/nocowboy/config/model-authority"
import { provide } from "@/nocowboy/instance"
import { Provider } from "@/provider/provider"
import { MessageID, SessionID } from "@/session/schema"
import { LLM } from "@/session/llm"
import { Session } from "@/session/session"
import type { MessageV2 } from "@/session/message-v2"
import { makeRuntime } from "@/effect/run-service"
import { lazy } from "@/util/lazy"
import type { SemanticAgent, SemanticAgentUsage } from "./runner"

/** Default per-subsystem wall-clock deadline. */
const DEFAULT_SEMANTIC_TIMEOUT_MS = 180_000
/** Default retry count after the first attempt fails. */
const DEFAULT_SEMANTIC_RETRIES = 1
/** Hard ceiling for a configured timeout; a call is never unbounded. */
const MAX_SEMANTIC_TIMEOUT_MS = 900_000
/** Hard ceiling for configured retries; a failing provider cannot loop forever. */
const MAX_SEMANTIC_RETRIES = 10
/** Default agent whose model and options back the semantic pass. */
const DEFAULT_SEMANTIC_AGENT = "reviewer"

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

/**
 * Read `audit.semantic` out of a resolved config. Pure, so the CLI can prove the
 * schema field is consumed rather than merely declared.
 */
export function semanticSettingsFromConfig(config: {
  audit?: { semantic?: SemanticSettings } | undefined
}): SemanticSettings | undefined {
  const semantic = config.audit?.semantic
  if (!semantic) return undefined
  const settings: SemanticSettings = {}
  if (semantic.model?.trim()) settings.model = semantic.model.trim()
  if (semantic.agent?.trim()) settings.agent = semantic.agent.trim()
  if (semantic.timeout_ms !== undefined) settings.timeout_ms = semantic.timeout_ms
  if (semantic.retries !== undefined) settings.retries = semantic.retries
  if (semantic.max_cost_usd !== undefined) settings.max_cost_usd = semantic.max_cost_usd
  if (semantic.max_tokens !== undefined) settings.max_tokens = semantic.max_tokens
  if (semantic.max_symbols !== undefined) settings.max_symbols = semantic.max_symbols
  if (semantic.max_edges !== undefined) settings.max_edges = semantic.max_edges
  return Object.keys(settings).length > 0 ? settings : undefined
}

/** Normalized, fully-defaulted settings used by the live agent. */
interface ResolvedSemanticSettings {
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

/** Validate and default the settings; an invalid value is refused, never clamped silently. */
export function resolveSemanticSettings(settings: SemanticSettings | undefined): ResolvedSemanticSettings {
  const problems: string[] = []
  const timeout = settings?.timeout_ms ?? DEFAULT_SEMANTIC_TIMEOUT_MS
  if (!Number.isInteger(timeout) || timeout <= 0 || timeout > MAX_SEMANTIC_TIMEOUT_MS) {
    problems.push(`timeout_ms must be an integer between 1 and ${MAX_SEMANTIC_TIMEOUT_MS}, got ${timeout}`)
  }
  const retries = settings?.retries ?? DEFAULT_SEMANTIC_RETRIES
  if (!Number.isInteger(retries) || retries < 0 || retries > MAX_SEMANTIC_RETRIES) {
    problems.push(`retries must be an integer between 0 and ${MAX_SEMANTIC_RETRIES}, got ${retries}`)
  }
  if (settings?.max_cost_usd !== undefined && (!Number.isFinite(settings.max_cost_usd) || settings.max_cost_usd < 0)) {
    problems.push(`max_cost_usd must be a non-negative number, got ${settings.max_cost_usd}`)
  }
  if (settings?.max_tokens !== undefined && (!Number.isInteger(settings.max_tokens) || settings.max_tokens <= 0)) {
    problems.push(`max_tokens must be a positive integer, got ${settings.max_tokens}`)
  }
  for (const [name, value] of [
    ["max_symbols", settings?.max_symbols],
    ["max_edges", settings?.max_edges],
  ] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
      problems.push(`${name} must be a positive integer, got ${value}`)
    }
  }
  if (problems.length > 0) throw new SemanticSettingsError(problems)
  return {
    ...(settings?.model ? { model: settings.model } : {}),
    agent: settings?.agent ?? DEFAULT_SEMANTIC_AGENT,
    timeoutMs: timeout,
    retries,
    ...(settings?.max_cost_usd !== undefined ? { maxCostUsd: settings.max_cost_usd } : {}),
    ...(settings?.max_tokens !== undefined ? { maxTokens: settings.max_tokens } : {}),
    ...(settings?.max_symbols !== undefined ? { maxSymbols: settings.max_symbols } : {}),
    ...(settings?.max_edges !== undefined ? { maxEdges: settings.max_edges } : {}),
  }
}

/** A model transport: turns one subsystem prompt into raw model text plus its cost. */
export interface SemanticTransportRequest {
  subsystem: string
  language: string
  prompt: string
  /** Resolved `provider/model` when the transport needs it up front. */
  model?: string
}

export interface SemanticTransportResult {
  /** Raw model text. Parsing happens in the agent so bad output is visible as text. */
  text: string
  /** Provider-reported cost in USD; a transport that cannot price reports 0. */
  costUsd: number
  /** Tokens consumed by the call; a transport that cannot measure reports 0. */
  tokens?: number
  /** `provider/model` that produced the text, for the run report. */
  model?: string
}

export interface SemanticTransport {
  call(request: SemanticTransportRequest, signal: AbortSignal): Promise<SemanticTransportResult>
}

export class SemanticTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`semantic agent timed out after ${timeoutMs}ms`)
    this.name = "SemanticTimeoutError"
  }
}

export class SemanticBudgetError extends Error {
  constructor(limitUsd: number, spentUsd: number) {
    super(`semantic cost budget exhausted: spent $${spentUsd.toFixed(4)} of $${limitUsd.toFixed(4)}`)
    this.name = "SemanticBudgetError"
  }
}

export class SemanticTokenBudgetError extends Error {
  constructor(limitTokens: number, spentTokens: number) {
    super(`semantic token budget exhausted: spent ${spentTokens} of ${limitTokens} token(s)`)
    this.name = "SemanticTokenBudgetError"
  }
}

function tryParse(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

/**
 * Extract the JSON payload from model text. Models wrap JSON in prose or a
 * fenced block often enough that a strict `JSON.parse` would turn a usable
 * answer into `unchecked`. The function only unwraps; it never invents a payload
 * — when no valid JSON exists the original text is returned and the runner marks
 * the subsystem `unchecked`.
 */
export function extractSemanticJson(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed) return ""
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const bodies = [trimmed]
  if (fenced?.[1]?.trim()) bodies.unshift(fenced[1].trim())
  for (const body of bodies) {
    const direct = tryParse(body)
    if (direct.ok) return direct.value
    const start = body.search(/[[{]/)
    if (start === -1) continue
    const end = Math.max(body.lastIndexOf("}"), body.lastIndexOf("]"))
    if (end <= start) continue
    const sliced = tryParse(body.slice(start, end + 1))
    if (sliced.ok) return sliced.value
  }
  return trimmed
}

function runWithTimeout<T>(run: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  const controller = new AbortController()
  let rejectTimeout: (reason: unknown) => void = () => {}
  const timeout = new Promise<never>((_, reject) => {
    rejectTimeout = reject
  })
  const timer = setTimeout(() => {
    controller.abort()
    rejectTimeout(new SemanticTimeoutError(timeoutMs))
  }, timeoutMs)
  return Promise.race([run(controller.signal), timeout]).finally(() => clearTimeout(timer))
}

interface CreateLiveSemanticAgentOptions {
  settings?: SemanticSettings
  transport: SemanticTransport
}

/**
 * The production `SemanticAgent`: bounded timeout and retries per subsystem plus
 * a cumulative cost ceiling, with cost and call counts exposed for the report.
 * A failure after the last retry is thrown, so the runner records the subsystem
 * as `unchecked` with the reason instead of aborting the whole run.
 */
export function createLiveSemanticAgent(options: CreateLiveSemanticAgentOptions): SemanticAgent {
  const settings = resolveSemanticSettings(options.settings)
  let spentUsd = 0
  let spentTokens = 0
  let calls = 0
  let model: string | undefined = settings.model
  return {
    analyze: async (request) => {
      let lastError: unknown
      for (let attempt = 0; attempt <= settings.retries; attempt++) {
        if (settings.maxCostUsd !== undefined && spentUsd >= settings.maxCostUsd) {
          throw new SemanticBudgetError(settings.maxCostUsd, spentUsd)
        }
        if (settings.maxTokens !== undefined && spentTokens >= settings.maxTokens) {
          throw new SemanticTokenBudgetError(settings.maxTokens, spentTokens)
        }
        try {
          const result = await runWithTimeout(
            (signal) =>
              options.transport.call(
                {
                  subsystem: request.subsystem,
                  language: request.language,
                  prompt: request.prompt,
                  ...(settings.model ? { model: settings.model } : {}),
                },
                signal,
              ),
            settings.timeoutMs,
          )
          calls += 1
          spentUsd += Number.isFinite(result.costUsd) && result.costUsd > 0 ? result.costUsd : 0
          spentTokens +=
            result.tokens !== undefined && Number.isFinite(result.tokens) && result.tokens > 0
              ? Math.round(result.tokens)
              : 0
          if (result.model?.trim()) model = result.model.trim()
          return extractSemanticJson(result.text)
        } catch (error) {
          lastError = error
          if (attempt >= settings.retries) break
        }
      }
      throw lastError instanceof Error ? lastError : new Error(String(lastError))
    },
    usage: (): SemanticAgentUsage => ({
      costUsd: spentUsd,
      calls,
      tokens: spentTokens,
      ...(model ? { model } : {}),
    }),
  }
}

const providers = lazy(() => makeRuntime(Provider.Service, Provider.defaultLayer))
const agents = lazy(() => makeRuntime(Agent.Service, Agent.defaultLayer))
const llm = lazy(() => makeRuntime(LLM.Service, LLM.defaultLayer))

/**
 * Which model a tool-less completion runs on, in the authority precedence:
 * an explicit audit setting, then the agent effective model (already resolved
 * from config by the model authority), then the one built-in default.
 * There is no whatever-the-provider-picks branch: an audit call never runs on
 * an unnamed model.
 */
export function resolveCompletionModel(
  explicit: string | undefined,
  agentModel: { providerID: string; modelID: string } | undefined,
): NoCowboyModelAuthority.Ref {
  return (
    NoCowboyModelAuthority.parse(explicit) ??
    (agentModel ? { providerID: agentModel.providerID, modelID: agentModel.modelID } : undefined) ??
    NoCowboyModelAuthority.DEFAULT_MODEL
  )
}

function resolveModel(explicit: string | undefined, agentModel?: { providerID: string; modelID: string }) {
  const ref = resolveCompletionModel(explicit, agentModel)
  const parsed = Provider.parseModel(NoCowboyModelAuthority.format(ref))
  return providers().runPromise((provider) => provider.getModel(parsed.providerID, parsed.modelID))
}

function resolveAgent(agent: string) {
  return agents().runPromise((service) => service.get(agent))
}

interface ConsumedStream {
  text: string
  usage?: LanguageModelUsage
}

function collectStream(stream: Stream.Stream<LLM.Event, unknown>): Effect.Effect<ConsumedStream, unknown> {
  return Effect.gen(function* () {
    let text = ""
    let usage: LanguageModelUsage | undefined
    yield* Stream.runForEach(stream, (event) =>
      Effect.gen(function* () {
        if (event.type === "error") return yield* Effect.fail(event.error)
        if (event.type === "abort") return yield* Effect.fail(new Error("semantic agent stream aborted"))
        if (event.type === "text-delta") {
          text += event.text
          return
        }
        if (event.type === "finish-step") {
          usage = event.usage
          return
        }
        if (event.type === "finish") usage = event.totalUsage
      }),
    )
    return { text, usage }
  })
}

/** One tool-less completion result with its provider-reported price. */
interface PromptCompletionResult {
  text: string
  costUsd: number
  tokens: number
  model: string
}

interface PromptCompletionRequest {
  /** Agent whose model/options back the completion. */
  agent: string
  /**
   * `provider/model`; omitted means the agent effective model from the
   * model authority, then the single built-in default.
   */
  model?: string
  prompt: string
  signal: AbortSignal
}

/**
 * Run one tool-less completion inside the caller-provided project instance.
 * Shared by the semantic pass and the live verifier: both need a single bounded
 * model call and the `provider/model` that answered. No tools are offered, so a
 * model can only produce text — the caller is responsible for validating it.
 */
export async function runPromptCompletion(request: PromptCompletionRequest): Promise<PromptCompletionResult> {
  const agent = await resolveAgent(request.agent)
  const model = await resolveModel(request.model, agent.model)
  const sessionID = SessionID.make(Identifier.ascending("session"))
  const user: MessageV2.User = {
    id: MessageID.ascending(),
    sessionID,
    role: "user",
    time: { created: Date.now() },
    agent: agent.name,
    model: { providerID: model.providerID, modelID: model.id },
  }
  const consumed = await llm().runPromise(
    (service) =>
      collectStream(
        service.stream({
          user,
          sessionID,
          model,
          agent,
          system: [],
          messages: [{ role: "user", content: request.prompt }],
          tools: {},
          toolChoice: "none",
          retries: 0,
        }),
      ),
    { signal: request.signal },
  )
  const priced = consumed.usage ? Session.getUsage({ model, usage: consumed.usage }) : undefined
  const cost = priced?.cost ?? 0
  const tokens = consumed.usage?.totalTokens ?? priced?.tokens.total ?? 0
  return {
    text: consumed.text,
    costUsd: Number.isFinite(cost) && cost > 0 ? cost : 0,
    tokens: Number.isFinite(tokens) && tokens > 0 ? tokens : 0,
    model: `${model.providerID}/${model.id}`,
  }
}

async function runModel(
  settings: ResolvedSemanticSettings,
  request: SemanticTransportRequest,
  signal: AbortSignal,
): Promise<SemanticTransportResult> {
  return runPromptCompletion({
    agent: settings.agent,
    ...(settings.model ? { model: settings.model } : {}),
    prompt: request.prompt,
    signal,
  })
}

/**
 * The real transport: one tool-less completion per subsystem inside the project
 * instance, priced from the provider usage. Kept behind `SemanticTransport` so
 * tests never reach a provider.
 */
export function createLiveSemanticTransport(input: {
  directory: string
  settings?: SemanticSettings
}): SemanticTransport {
  let cached: ResolvedSemanticSettings | undefined
  const settings = () => (cached ??= resolveSemanticSettings(input.settings))
  return {
    call: async (request, signal) => {
      return await provide({ directory: input.directory, fn: () => runModel(settings(), request, signal) })
    },
  }
}
