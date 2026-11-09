/**
 * Live adversarial verifier: the production seam between the audit findings and
 * an independent model session.
 *
 * `verifier.ts` owns the contract (independence, read-only, evidence + repro
 * proof chain) and `repro.ts` owns the guarded repro runner. This module answers
 * one question: how does `audit verify` turn a finding into a verdict without a
 * human-produced attestation file?
 *
 * The model call sits behind `VerifierTransport`. Tests inject a deterministic
 * (or failing) transport, so no network is ever touched there. The real
 * transport (`createLiveVerifierTransport`) runs one tool-less completion through
 * the configured agent/model inside the project instance.
 *
 * The agent layer above the transport owns the operational budget: a hard
 * per-call timeout and bounded retries. A transport failure after the last retry
 * is thrown, so `verifyFindings` records the finding as `unverified` instead of
 * aborting the run or corrupting precision.
 *
 * Trust boundary: the model's text is parsed and validated. A malformed answer
 * is an error (the finding stays unverified), never a verdict. The finding's own
 * evidence is never read back as proof, and a model can never claim the manual
 * witness/timestamp path — any `attestation` in its answer is ignored.
 */

import { provide } from "@/nocowboy/instance"
import { extractSemanticJson, runPromptCompletion } from "../semantic/live"
import type { AuditFinding } from "../finding"
import { redactForModel } from "../sandbox/redaction"
import type { ReproResult } from "./repro"
import {
  type VerifierConfig,
  type VerifierDecision,
  type VerifierIdentity,
  type VerifierRunner,
} from "./verifier"

/** A model transport: turns one verifier prompt into raw model text. */
export interface VerifierTransportRequest {
  finding: AuditFinding
  verifier: VerifierIdentity
  /** The repro result the verifier must reason about, when one was run. */
  repro?: ReproResult
  prompt: string
}

export interface VerifierTransportResult {
  /** Raw model text. Parsing happens here so bad output is visible as an error. */
  text: string
  /** `provider/model` that answered, for diagnostics. */
  model?: string
  /** Provider cost in USD; a transport that cannot price reports 0. */
  costUsd?: number
  /** Tokens consumed by the call; a transport that cannot measure reports 0. */
  tokens?: number
}

export interface VerifierTransport {
  call(request: VerifierTransportRequest, signal: AbortSignal): Promise<VerifierTransportResult>
}

export class VerifierTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`verifier agent timed out after ${timeoutMs}ms`)
    this.name = "VerifierTimeoutError"
  }
}

export class VerifierResponseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "VerifierResponseError"
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function clip(value: string, max = 4_000): string {
  if (value.length <= max) return value
  return `${value.slice(0, max)}\n…[truncated ${value.length - max} chars]`
}

interface VerifierPromptInput {
  finding: AuditFinding
  verifier: VerifierIdentity
  repro?: ReproResult
}

/**
 * Render the adversarial verifier prompt. The prompt is evidence-first: it shows
 * the claim and the repro outcome, forbids restating the detector's evidence,
 * and pins the output schema. It never asks the model for a witness — a model
 * cannot attest for a human.
 */
export function renderVerifierPrompt(input: VerifierPromptInput): string {
  const lines: string[] = []
  lines.push("You are an independent adversarial verifier. A detector produced the claim below;")
  lines.push("your job is to prove or reject it. You are read-only. You may not edit files.")
  lines.push("")
  lines.push(`Verifier: ${input.verifier.agent} (${input.verifier.model})`)
  lines.push("")
  lines.push("Claim:")
  lines.push(
    JSON.stringify(
      {
        id: input.finding.id,
        language: input.finding.language,
        ruleId: input.finding.ruleId,
        ruleVersion: input.finding.ruleVersion,
        severity: input.finding.severity,
        confidence: input.finding.confidence,
        path: input.finding.path,
        line: input.finding.line,
        message: redactForModel(input.finding.message).text,
        repro: redactForModel(input.finding.repro).text,
      },
      null,
      2,
    ),
  )
  lines.push("")
  lines.push("The detector's own evidence is NOT proof. Do not repeat it. Read the cited code and")
  lines.push("judge only what you can observe yourself.")
  lines.push("")
  if (input.repro) {
    lines.push("Repro outcome (bounded, read-only, run for you):")
    lines.push(`  command: ${input.repro.command}`)
    lines.push(`  status: ${input.repro.status}`)
    lines.push(`  exitCode: ${input.repro.exitCode ?? "null"}`)
    lines.push(`  timedOut: ${input.repro.timedOut}`)
    if (input.repro.treeChanged !== undefined) lines.push(`  treeChanged: ${input.repro.treeChanged}`)
    if (input.repro.blockedReason) lines.push(`  blockedReason: ${input.repro.blockedReason}`)
    if (input.repro.stdout.trim()) {
      lines.push("  stdout:")
      lines.push(indent(clip(redactForModel(input.repro.stdout).text)))
    }
    if (input.repro.stderr.trim()) {
      lines.push("  stderr:")
      lines.push(indent(clip(redactForModel(input.repro.stderr).text)))
    }
  } else {
    lines.push("No automated repro was run for this finding.")
  }
  lines.push("")
  lines.push("Rules:")
  lines.push("- Confirm ONLY if you observed concrete evidence yourself: exact line content, a call edge,")
  lines.push("  or command output that proves the defect. Put that evidence in `evidence`.")
  lines.push("- If you cannot prove it, reject it. A timed-out repro, a changed working tree, or the")
  lines.push("  detector's own claim is never proof.")
  lines.push("- Every rejection must state a `reason`.")
  lines.push("- Do not invent a witness, timestamp or attestation. You are not a human spot-check.")
  lines.push("")
  lines.push("Answer with JSON only, no prose:")
  lines.push('{"verdict":"confirmed"|"rejected","evidence":["..."],"reason":"..."}')
  return lines.join("\n")
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n")
}

/**
 * Parse the verifier answer at the trust boundary. The answer must be a JSON
 * object with a `confirmed`/`rejected` verdict and a string `evidence` array; a
 * malformed answer is an error so the finding stays `unverified`. Any
 * `attestation` field is deliberately ignored: a model cannot be a witness.
 */
export function parseVerifierDecision(text: string): VerifierDecision {
  const payload = extractSemanticJson(text)
  if (!isRecord(payload)) {
    throw new VerifierResponseError("the verifier response must be a JSON object")
  }
  const verdict = payload.verdict
  if (verdict !== "confirmed" && verdict !== "rejected") {
    throw new VerifierResponseError('the verifier response must set "verdict" to "confirmed" or "rejected"')
  }
  const rawEvidence = payload.evidence
  if (!Array.isArray(rawEvidence)) {
    throw new VerifierResponseError('the verifier response must include an "evidence" array')
  }
  const evidence: string[] = []
  for (const item of rawEvidence) {
    if (typeof item !== "string") {
      throw new VerifierResponseError('every verifier "evidence" item must be a string')
    }
    if (item.trim()) evidence.push(item.trim())
  }
  const reason = typeof payload.reason === "string" && payload.reason.trim() ? payload.reason.trim() : undefined
  return { verdict, evidence, ...(reason ? { reason } : {}) }
}

interface CreateLiveVerifierRunnerOptions {
  config: VerifierConfig
  transport: VerifierTransport
}

/**
 * The production `VerifierRunner`: bounded timeout and retries per finding over
 * an injected transport. A failure after the last retry is thrown so the
 * orchestrator marks the finding `unverified` rather than rejecting it.
 */
export function createLiveVerifierRunner(options: CreateLiveVerifierRunnerOptions): VerifierRunner {
  const config = options.config
  return {
    async verify(request) {
      const prompt = renderVerifierPrompt({
        finding: request.finding,
        verifier: request.verifier,
        ...(request.repro ? { repro: request.repro } : {}),
      })
      let lastError: unknown
      for (let attempt = 0; attempt <= config.retries; attempt++) {
        try {
          const controller = new AbortController()
          let rejectTimeout: (reason: unknown) => void = () => {}
          const timeout = new Promise<never>((_, reject) => {
            rejectTimeout = reject
          })
          const timer = setTimeout(() => {
            controller.abort()
            rejectTimeout(new VerifierTimeoutError(config.agentTimeoutMs))
          }, config.agentTimeoutMs)
          let result: VerifierTransportResult
          try {
            result = await Promise.race([
              options.transport.call(
                {
                  finding: request.finding,
                  verifier: request.verifier,
                  ...(request.repro ? { repro: request.repro } : {}),
                  prompt,
                },
                controller.signal,
              ),
              timeout,
            ])
          } finally {
            clearTimeout(timer)
          }
          return parseVerifierDecision(result.text)
        } catch (error) {
          lastError = error
          if (attempt >= config.retries) break
        }
      }
      throw lastError instanceof Error ? lastError : new Error(String(lastError))
    },
  }
}

/**
 * The real transport: one tool-less completion through the configured verifier
 * agent/model inside the project instance. Kept behind `VerifierTransport` so
 * tests never reach a provider.
 */
export function createLiveVerifierTransport(input: {
  directory: string
  /** Agent whose model/options back the completion (the resolved verifier). */
  agent: string
  /** `provider/model`; omitted means the provider's default model. */
  model?: string
  /** Final redaction applied to the rendered prompt before it leaves the process. */
  redact?: (text: string) => string
}): VerifierTransport {
  return {
    call: async (request, signal) => {
      const result = await provide({
        directory: input.directory,
        fn: () =>
          runPromptCompletion({
            agent: input.agent,
            ...(input.model ? { model: input.model } : {}),
            prompt: input.redact ? input.redact(request.prompt) : request.prompt,
            signal,
          }),
      })
      return {
        text: result.text,
        model: result.model,
        costUsd: result.costUsd,
        tokens: result.tokens,
      }
    },
  }
}
