/**
 * One semantic audit run over one subsystem.
 *
 * The deterministic core already produced the graph and its own findings. This
 * runner assembles the bounded graph slice, renders the language-aware prompt
 * and hands it to an INJECTED agent. No model, provider or network is imported
 * here: production supplies an agent session, tests supply a fake.
 *
 * Language coverage is explicit. `unknown` (or a language without a pack) never
 * calls the agent and is reported as `unchecked`, never as `clean`; a clean
 * verdict requires a completed agent run that returned no valid claim.
 */

import { dedupeFindings, type AuditFinding } from "../finding"
import type { LanguagePack } from "../languages/types"
import type { StackPromptSection } from "../stacks/types"
import { EMPTY_GRAPH_SNAPSHOT, type GraphSnapshot } from "../../knowledge-graph/provider"
import type { ContextBundle } from "../context/types"
import { scanContextForInjection } from "../sandbox/injection"
import { renderSemanticPrompt } from "./prompt"
import { buildSemanticSlice, type SemanticSlice, type SemanticSliceLimits } from "./slice"
import { toSemanticFinding, validateSemanticClaim } from "./validator"

export interface SemanticAgentRequest {
  subsystem: string
  language: string
  prompt: string
  slice: SemanticSlice
}

/** Cost and call totals a production agent reports for the run report. */
export interface SemanticAgentUsage {
  /** Cumulative provider cost in USD for this agent instance. */
  costUsd: number
  /** Completed transport calls, retries included. */
  calls: number
  /** `provider/model` that answered, when known. */
  model?: string
  /** Cumulative tokens billed across completed calls, when the agent can measure them. */
  tokens?: number
}

/**
 * The seam the engine plugs into. A production implementation runs the prompt
 * through a selected agent/session; tests use a deterministic fake.
 */
export interface SemanticAgent {
  analyze(request: SemanticAgentRequest): Promise<unknown>
  /** Optional spend totals; a fake without pricing simply omits it. */
  usage?(): SemanticAgentUsage
}

export interface SemanticRejection {
  /** The raw claim that failed validation. */
  claim: unknown
  problems: string[]
}

export type SemanticRunStatus = "clean" | "findings" | "unchecked"

export interface SemanticRunResult {
  subsystem: string
  language: string
  status: SemanticRunStatus
  /** True only when a language-aware agent run completed. */
  checked: boolean
  /** Why the subsystem was left unchecked. Empty for a checked run. */
  reason: string
  /** Contract-valid semantic findings; empty for clean and unchecked runs. */
  findings: AuditFinding[]
  /** Claims the validator discarded, with every problem found. */
  rejected: SemanticRejection[]
  /** The exact input the agent saw (structure only, no file contents). */
  slice: SemanticSlice
  /** Wall-clock time spent in the agent call; 0 for a run that never called one. */
  elapsedMs: number
}

export interface RunSemanticSubsystemOptions extends SemanticSliceLimits {
  subsystem: string
  language: string
  files: readonly string[]
  graph?: GraphSnapshot
  /** Deterministic findings from the same audit; filtered to the zone. */
  findings?: readonly AuditFinding[]
  /** Bounded source context for this subsystem, assembled by `audit/context`. */
  context?: ContextBundle
  /** The language pack that supplies idioms and typical defects. */
  pack?: LanguagePack
  /** Prompt recipes of the StackPacks detected in this subsystem's files. */
  stacks?: readonly StackPromptSection[]
  agent: SemanticAgent
}

function unchecked(
  options: { subsystem: string; language: string },
  slice: SemanticSlice,
  reason: string,
): SemanticRunResult {
  return {
    subsystem: options.subsystem,
    language: options.language,
    status: "unchecked",
    checked: false,
    reason,
    findings: [...scanContextForInjection(slice.context)],
    rejected: [],
    slice,
    elapsedMs: 0,
  }
}

function extractClaims(output: unknown): readonly unknown[] | undefined {
  if (Array.isArray(output)) return output
  if (output && typeof output === "object" && !Array.isArray(output)) {
    const findings = (output as { findings?: unknown }).findings
    if (Array.isArray(findings)) return findings
  }
  return undefined
}

function normalizeLanguage(language: string): string {
  return language.trim().toLowerCase() || "unknown"
}

/**
 * Run the semantic pass for one subsystem.
 *
 * The unchecked reasons are stable literals so coverage can group them:
 * `unknown-language`, `unsupported-language`, `language-pack-mismatch`,
 * `agent-error: ...`, `invalid-agent-output: ...`.
 */
export async function runSemanticSubsystem(options: RunSemanticSubsystemOptions): Promise<SemanticRunResult> {
  const language = normalizeLanguage(options.language)
  const slice = buildSemanticSlice({
    subsystem: options.subsystem,
    language,
    files: options.files,
    graph: options.graph ?? EMPTY_GRAPH_SNAPSHOT,
    findings: options.findings,
    ...(options.context ? { context: options.context } : {}),
    limits: { maxSymbols: options.maxSymbols, maxEdges: options.maxEdges },
  })

  const injection = scanContextForInjection(slice.context)

  if (language === "unknown") return unchecked({ subsystem: options.subsystem, language }, slice, "unknown-language")
  if (!options.pack) return unchecked({ subsystem: options.subsystem, language }, slice, "unsupported-language")
  if (normalizeLanguage(options.pack.language) !== language) {
    return unchecked({ subsystem: options.subsystem, language }, slice, "language-pack-mismatch")
  }

  const prompt = renderSemanticPrompt({
    language,
    pack: options.pack,
    slice,
    ...(options.stacks && options.stacks.length > 0 ? { stacks: options.stacks } : {}),
  })
  const started = performance.now()
  let output: unknown
  try {
    output = await options.agent.analyze({ subsystem: options.subsystem, language, prompt, slice })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return {
      ...unchecked({ subsystem: options.subsystem, language }, slice, `agent-error: ${reason}`),
      elapsedMs: performance.now() - started,
    }
  }

  const elapsedMs = performance.now() - started
  const claims = extractClaims(output)
  if (!claims) {
    return {
      ...unchecked({ subsystem: options.subsystem, language }, slice, "invalid-agent-output: expected an array or { findings: [...] }"),
      elapsedMs,
    }
  }

  const valid: AuditFinding[] = []
  const rejected: SemanticRejection[] = []
  for (const raw of claims) {
    const result = validateSemanticClaim(raw, { files: slice.files })
    if (result.ok) valid.push(toSemanticFinding(result.claim, language))
    else rejected.push({ claim: raw, problems: result.problems })
  }

  const findings = dedupeFindings([...valid, ...injection])
  return {
    subsystem: options.subsystem,
    language,
    status: findings.length > 0 ? "findings" : "clean",
    checked: true,
    reason: "",
    findings,
    rejected,
    slice,
    elapsedMs,
  }
}
