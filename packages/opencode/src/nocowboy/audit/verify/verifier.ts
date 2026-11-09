/**
 * Adversarial verification of audit findings.
 *
 * A detector's output is a hypothesis until an independent verifier proves it.
 * This module is the contract for that second opinion:
 *
 *   - the verifier is a different agent AND a different model from the
 *     detector, and its permission ruleset is read-only (edit denied, mutating
 *     shell denied) while still allowing a repro command;
 *   - the verifier decides `confirmed` or `rejected` and must attach evidence;
 *   - a confirmed verdict needs verifier evidence AND a completed repro (or a
 *     manual attestation with witness + timestamp) — the finding's own evidence
 *     never counts as proof, and a repro that timed out is not proof either;
 *   - a repro that changes the working tree invalidates the verification;
 *   - rejected findings never reach the main report; they are carried in a
 *     separate section with a reason;
 *   - precision = confirmed / (confirmed + rejected), reported per run;
 *   - a manual spot-check is a first-class attestation (witness + timestamp),
 *     used when repro cannot be automated.
 *
 * The runner is injectable: tests drive the contract without a live model,
 * and production supplies a runner backed by the selected agent/session.
 */

import { evaluate } from "@/permission/evaluate"
import { mutatingBash } from "@/nocowboy/agent"
import { NoCowboyModelAuthority } from "@/nocowboy/config/model-authority"
import type { AuditFinding } from "../finding"
import { renderText, type TextOptions } from "../report"
import { redactForLog } from "../sandbox/redaction"
import {
  DEFAULT_MAX_OUTPUT_CHARS,
  DEFAULT_REPRO_TIMEOUT_MS,
  formatReproEvidence,
  type ReproResult,
  type ReproRunner,
} from "./repro"

export const DEFAULT_VERIFIER_AGENT = "reviewer"
/** The verifier default is the reviewer default; the model authority owns it. */
export const DEFAULT_VERIFIER_MODEL = NoCowboyModelAuthority.format(
  NoCowboyModelAuthority.defaultFor(DEFAULT_VERIFIER_AGENT),
)
export const MAX_REPRO_TIMEOUT_MS = 600_000
/** Default per-finding deadline for one live verifier model call. */
const DEFAULT_VERIFIER_TIMEOUT_MS = 120_000
/** Default retries after a failed live verifier call. */
const DEFAULT_VERIFIER_RETRIES = 1
/** Hard ceiling for a configured verifier call timeout. */
const MAX_VERIFIER_TIMEOUT_MS = 600_000
/** Hard ceiling for configured retries; a failing provider cannot loop forever. */
const MAX_VERIFIER_RETRIES = 10

export type VerifierAction = "allow" | "deny" | "ask"

export interface VerifierRule {
  permission: string
  pattern: string
  action: VerifierAction
}

export type VerifierRuleset = VerifierRule[]

export interface VerifierIdentity {
  /** Agent name, e.g. `reviewer`. */
  agent: string
  /** Model in `provider/model` form, e.g. `moonshotai/kimi-k3`. */
  model: string
}

export interface VerifierConfig {
  verifier: VerifierIdentity
  detector: VerifierIdentity
  /** The verifier agent's permission ruleset; validated to be read-only. */
  permission: VerifierRuleset
  /** The verifier must be allowed to run the finding's repro command. */
  allowRepro: boolean
  /** Hard per-repro timeout. */
  reproTimeoutMs: number
  /** Hard per-finding deadline for one live verifier call. */
  agentTimeoutMs: number
  /** Retries after a failed live verifier call. */
  retries: number
}

export interface VerifierAgentDescriptor {
  name: string
  /** `provider/model`, or a structured model. */
  model?: string | { providerID: string; modelID: string }
  permission: VerifierRuleset
}

/** `audit.verify` settings from `nocowboy.json`. */
export interface AuditVerifySettings {
  agent?: string
  model?: string
  /** Optional read-only ruleset; validated by `validateVerifierConfig`. */
  permissions?: readonly VerifierRule[]
  allow_repro?: boolean
  repro_timeout_ms?: number
  /** Per-finding deadline for one live verifier call. */
  timeout_ms?: number
  /** Retries after a failed live verifier call. */
  retries?: number
}

/**
 * Read `audit.verify` out of a resolved config. Kept pure so the CLI can prove
 * that the schema field is actually consumed, not just declared.
 */
export function verifierSettingsFromConfig(config: {
  audit?: { verify?: AuditVerifySettings } | undefined
}): AuditVerifySettings | undefined {
  const verify = config.audit?.verify
  if (!verify) return undefined
  const settings: AuditVerifySettings = {}
  if (verify.agent?.trim()) settings.agent = verify.agent.trim()
  if (verify.model?.trim()) settings.model = verify.model.trim()
  if (verify.permissions && verify.permissions.length > 0) {
    settings.permissions = verify.permissions.map((rule) => ({ ...rule }))
  }
  if (verify.allow_repro !== undefined) settings.allow_repro = verify.allow_repro
  if (verify.repro_timeout_ms !== undefined) settings.repro_timeout_ms = verify.repro_timeout_ms
  if (verify.timeout_ms !== undefined) settings.timeout_ms = verify.timeout_ms
  if (verify.retries !== undefined) settings.retries = verify.retries
  return Object.keys(settings).length > 0 ? settings : undefined
}

export class VerifierConfigError extends Error {
  readonly problems: string[]
  constructor(problems: readonly string[]) {
    super(`invalid audit verifier configuration: ${problems.join("; ")}`)
    this.name = "VerifierConfigError"
    this.problems = [...problems]
  }
}

export class VerificationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "VerificationError"
  }
}

export function permissionAction(rules: readonly VerifierRule[], permission: string, pattern: string): VerifierAction {
  return evaluate(permission, pattern, [...rules]).action
}

/**
 * The shipped read-only verifier permission: every command is allowed, then the
 * reviewer's mutation denylist is applied, then edits are denied. This is the
 * same denylist the built-in reviewer uses — a strict allowlist would also block
 * the verification commands the verifier exists to run.
 */
export function verifierPermission(): VerifierRuleset {
  const rules: VerifierRuleset = [
    { permission: "read", pattern: "*", action: "allow" },
    { permission: "bash", pattern: "*", action: "allow" },
  ]
  for (const [pattern, action] of Object.entries(mutatingBash)) {
    rules.push({ permission: "bash", pattern, action })
  }
  // `mutatingBash` already carries the shell-chaining and write-redirection
  // denials (spaced and no-space forms), so there is one policy source.
  rules.push({ permission: "edit", pattern: "*", action: "deny" })
  return rules
}

function modelLabel(model: VerifierAgentDescriptor["model"]): string {
  if (!model) return ""
  return typeof model === "string" ? model.trim() : `${model.providerID}/${model.modelID}`.trim()
}

function normalizeModel(model: string): string {
  return model.trim().toLowerCase()
}

/** Providers that resell another vendor model behind their own name. */
const AGGREGATOR_PROVIDERS = new Set(["openrouter", "requesty", "vercel", "litellm", "together", "fireworks", "groq"])

/**
 * Model family/vendor. provider/model is the normal form; an aggregator
 * (openrouter/qwen/qwen3.8-flash) names the real vendor in the next segment.
 * A verifier from the same family as the detector is not independent.
 */
export function modelVendor(model: string): string {
  const parts = model
    .trim()
    .toLowerCase()
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean)
  const provider = parts[0] ?? ""
  if (AGGREGATOR_PROVIDERS.has(provider) && parts.length >= 2) return parts[1] ?? ""
  return provider
}

/** The structural independence and read-only checks. Pure. */
export function validateVerifierConfig(config: VerifierConfig): string[] {
  const problems: string[] = []
  if (!config.verifier.agent.trim()) problems.push("verifier agent is empty")
  if (!config.verifier.model.trim()) problems.push("verifier model is empty")
  if (!config.detector.agent.trim()) problems.push("detector agent is empty")
  if (!config.detector.model.trim()) problems.push("detector model is empty")

  if (config.verifier.agent.trim() && config.verifier.agent.trim() === config.detector.agent.trim()) {
    problems.push(`verifier agent ${config.verifier.agent} matches the detector agent; verification is not independent`)
  }
  if (
    config.verifier.model.trim() &&
    config.detector.model.trim() &&
    normalizeModel(config.verifier.model) === normalizeModel(config.detector.model)
  ) {
    problems.push(`verifier model ${config.verifier.model} matches the detector model; verification is not independent`)
  }

  const verifierVendor = modelVendor(config.verifier.model)
  const detectorVendor = modelVendor(config.detector.model)
  if (verifierVendor && detectorVendor && verifierVendor === detectorVendor) {
    problems.push("verifier vendor " + verifierVendor + " matches the detector vendor; verification needs a different model family")
  }

  if (!config.allowRepro) problems.push("the verifier must be allowed to run a repro command")

  if (
    !Number.isInteger(config.reproTimeoutMs) ||
    config.reproTimeoutMs <= 0 ||
    config.reproTimeoutMs > MAX_REPRO_TIMEOUT_MS
  ) {
    problems.push(
      `repro timeout must be an integer between 1 and ${MAX_REPRO_TIMEOUT_MS}ms, got ${config.reproTimeoutMs}`,
    )
  }
  if (
    !Number.isInteger(config.agentTimeoutMs) ||
    config.agentTimeoutMs <= 0 ||
    config.agentTimeoutMs > MAX_VERIFIER_TIMEOUT_MS
  ) {
    problems.push(
      `verifier timeout must be an integer between 1 and ${MAX_VERIFIER_TIMEOUT_MS}ms, got ${config.agentTimeoutMs}`,
    )
  }
  if (!Number.isInteger(config.retries) || config.retries < 0 || config.retries > MAX_VERIFIER_RETRIES) {
    problems.push(`verifier retries must be an integer between 0 and ${MAX_VERIFIER_RETRIES}, got ${config.retries}`)
  }

  if (permissionAction(config.permission, "edit", "src/index.ts") !== "deny") {
    problems.push("the verifier is not read-only: edit must be denied")
  }
  if (permissionAction(config.permission, "read", "src/index.ts") === "deny") {
    problems.push("the verifier cannot read the code it must verify")
  }
  if (permissionAction(config.permission, "bash", "*") === "deny") {
    problems.push("the verifier cannot run any bash, so it cannot run a repro command")
  }
  for (const command of ["git commit -m verify", "rm -rf build", "echo hi > out.txt", "echo hi>out.txt"]) {
    if (permissionAction(config.permission, "bash", command) !== "deny") {
      problems.push(`the verifier is not read-only: \`${command}\` must be denied`)
    }
  }
  return problems
}

export function assertVerifierConfig(config: VerifierConfig): void {
  const problems = validateVerifierConfig(config)
  if (problems.length > 0) throw new VerifierConfigError(problems)
}

/**
 * Resolve `audit.verify` settings against a concrete agent descriptor. The
 * descriptor must be the agent selected by `agent` (usually the read-only
 * reviewer), so a permission set can never be silently attached to another
 * agent's name.
 */
export function resolveVerifierConfig(input: {
  settings?: AuditVerifySettings
  agent: VerifierAgentDescriptor
  detector: VerifierIdentity
}): VerifierConfig {
  const settings = input.settings ?? {}
  const agentName = settings.agent?.trim() || input.agent.name.trim()
  if (agentName !== input.agent.name.trim()) {
    throw new VerifierConfigError([
      `audit.verify.agent "${agentName}" does not match the supplied agent descriptor "${input.agent.name}"`,
    ])
  }
  const config: VerifierConfig = {
    verifier: {
      agent: agentName,
      model: settings.model?.trim() || modelLabel(input.agent.model),
    },
    detector: { agent: input.detector.agent.trim(), model: input.detector.model.trim() },
    permission: settings.permissions ? [...settings.permissions] : [...input.agent.permission],
    allowRepro: settings.allow_repro ?? true,
    reproTimeoutMs: settings.repro_timeout_ms ?? DEFAULT_REPRO_TIMEOUT_MS,
    agentTimeoutMs: settings.timeout_ms ?? DEFAULT_VERIFIER_TIMEOUT_MS,
    retries: settings.retries ?? DEFAULT_VERIFIER_RETRIES,
  }
  assertVerifierConfig(config)
  return config
}

/** Identity used when no `audit.verify` settings are present. */
export function defaultVerifierConfig(detector: VerifierIdentity): VerifierConfig {
  return resolveVerifierConfig({
    agent: {
      name: DEFAULT_VERIFIER_AGENT,
      model: DEFAULT_VERIFIER_MODEL,
      permission: verifierPermission(),
    },
    detector,
    settings: { allow_repro: true, repro_timeout_ms: DEFAULT_REPRO_TIMEOUT_MS },
  })
}

export interface VerifierDecision {
  verdict: "confirmed" | "rejected"
  evidence: readonly string[]
  /** Required for a rejection; optional rationale for a confirmation. */
  reason?: string
  /** Present only for a human spot-check. */
  attestation?: { witness: string; at: string }
}

export interface VerifierRequest {
  finding: AuditFinding
  verifier: VerifierIdentity
  /** Output of the finding's repro, when it was run. */
  repro?: ReproResult
  /** Always true: the verifier contract has no write path. */
  readOnly: true
}

/** An independent verifier. Production backs this with a separate agent run. */
export interface VerifierRunner {
  verify(request: VerifierRequest): Promise<VerifierDecision>
}

export interface VerifierVerdict {
  findingId: string
  verdict: "confirmed" | "rejected"
  evidence: string[]
  /** Non-empty for every rejection. */
  reason: string
  method: "automated" | "manual"
  verifier: VerifierIdentity
  repro?: ReproResult
  attestation?: { witness: string; at: string }
}

export interface RejectedFinding {
  finding: AuditFinding
  verdict: VerifierVerdict
}

export interface UnverifiedFinding {
  finding: AuditFinding
  reason: string
}

export interface VerificationTotals {
  findings: number
  confirmed: number
  rejected: number
  unverified: number
}

export interface VerificationReport {
  confirmed: AuditFinding[]
  rejected: RejectedFinding[]
  unverified: UnverifiedFinding[]
  /** `confirmed / (confirmed + rejected)`; `null` when nothing was decided. */
  precision: number | null
  totals: VerificationTotals
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    const trimmed = value.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

export interface VerifyFindingOptions {
  finding: AuditFinding
  config: VerifierConfig
  runner: VerifierRunner
  /** Omit to skip automated repro (e.g. a manual attestation run). */
  repro?: ReproRunner
  cwd?: string
}

/**
 * Verify one finding. The order is deliberate:
 *   1. config independence is asserted before anything runs;
 *   2. repro is bounded and guarded by the read-only runner;
 *   3. a repro that wrote to the tree rejects the finding outright;
 *   4. the independent runner decides, and an evidence-free confirmation is
 *      downgraded to a rejection.
 */
export async function verifyFinding(options: VerifyFindingOptions): Promise<VerifierVerdict> {
  const { finding, config, runner } = options
  assertVerifierConfig(config)

  const reproResult =
    options.repro && config.allowRepro && finding.repro.trim()
      ? await options.repro.run({ command: finding.repro, cwd: options.cwd, timeoutMs: config.reproTimeoutMs })
      : undefined

  if (reproResult?.status === "write-violation") {
    return {
      findingId: finding.id,
      verdict: "rejected",
      evidence: formatReproEvidence(reproResult),
      reason: "the repro modified the working tree; a verification run must be read-only",
      method: "automated",
      verifier: { ...config.verifier },
      repro: reproResult,
    }
  }

  const decision = await runner.verify({
    finding,
    verifier: { ...config.verifier },
    repro: reproResult,
    readOnly: true,
  })
  const evidence = uniqueStrings(decision.evidence)
  const attestation = decision.attestation

  if (decision.verdict === "confirmed" && evidence.length === 0) {
    const reason =
      reproResult?.status === "timed-out"
        ? "the repro timed out and the verifier supplied no evidence; an unproven finding is not confirmed"
        : "the verifier confirmed without evidence; an unproven finding is not confirmed"
    return {
      findingId: finding.id,
      verdict: "rejected",
      evidence,
      reason,
      method: attestation ? "manual" : "automated",
      verifier: { ...config.verifier },
      ...(reproResult ? { repro: reproResult } : {}),
      ...(attestation ? { attestation } : {}),
    }
  }

  // A confirmation is a proof chain: verifier evidence plus a repro that ran to
  // completion, or a recorded manual spot-check. Evidence alone is a claim; a
  // timed-out/blocked/spawn-error repro proves nothing. Without a chain the
  // finding stays out of the main report as a rejection.
  if (decision.verdict === "confirmed" && !attestation && reproResult?.status !== "completed") {
    const reason = reproResult
      ? reproResult.status === "timed-out"
        ? "the repro timed out; a confirmation needs a completed repro or a manual attestation"
        : `the repro did not complete (status: ${reproResult.status}); a confirmation needs a completed repro or a manual attestation`
      : "no repro was run; a confirmation needs a completed repro or a manual attestation"
    return {
      findingId: finding.id,
      verdict: "rejected",
      evidence,
      reason,
      method: "automated",
      verifier: { ...config.verifier },
      ...(reproResult ? { repro: reproResult } : {}),
    }
  }

  const reason =
    decision.reason?.trim() ??
    (decision.verdict === "rejected" ? "the verifier rejected the finding without a stated reason" : "")

  return {
    findingId: finding.id,
    verdict: decision.verdict,
    evidence,
    reason: decision.verdict === "rejected" ? reason || "the verifier rejected the finding" : reason,
    method: attestation ? "manual" : "automated",
    verifier: { ...config.verifier },
    ...(reproResult ? { repro: reproResult } : {}),
    ...(attestation ? { attestation } : {}),
  }
}

export interface VerifyFindingsOptions {
  findings: readonly AuditFinding[]
  config: VerifierConfig
  runner: VerifierRunner
  repro?: ReproRunner
  cwd?: string
}

/**
 * Verify a batch. A runner failure is reported as `unverified` — never
 * silently counted as a rejection, which would corrupt precision.
 */
export async function verifyFindings(options: VerifyFindingsOptions): Promise<VerificationReport> {
  assertVerifierConfig(options.config)
  const confirmed: AuditFinding[] = []
  const rejected: RejectedFinding[] = []
  const unverified: UnverifiedFinding[] = []

  for (const finding of options.findings) {
    let verdict: VerifierVerdict
    try {
      verdict = await verifyFinding({
        finding,
        config: options.config,
        runner: options.runner,
        repro: options.repro,
        cwd: options.cwd,
      })
    } catch (error) {
      unverified.push({
        finding,
        reason: error instanceof Error ? error.message : String(error),
      })
      continue
    }
    if (verdict.verdict === "confirmed") {
      const reproEvidence = verdict.repro ? formatReproEvidence(verdict.repro) : []
      confirmed.push({
        ...finding,
        confidence: "confirmed",
        evidence: uniqueStrings([...finding.evidence, ...verdict.evidence, ...reproEvidence]),
      })
    } else {
      rejected.push({ finding, verdict })
    }
  }

  const decided = confirmed.length + rejected.length
  return {
    confirmed,
    rejected,
    unverified,
    precision: decided === 0 ? null : confirmed.length / decided,
    totals: {
      findings: options.findings.length,
      confirmed: confirmed.length,
      rejected: rejected.length,
      unverified: unverified.length,
    },
  }
}

/**
 * The three outcomes an audit report must distinguish.
 *
 * `confirmed` — the verifier proved the finding; `hypothesis` — the finding is
 * still an unproven claim (including a rejected claim: a refuted hypothesis is
 * not proof of a defect either); `unchecked` — no verdict was produced, so the
 * zone is a gap, never clean.
 */
export interface VerificationClassification {
  confirmed: string[]
  hypothesis: string[]
  unchecked: string[]
}

export function classifyVerification(input: {
  /** Every finding in the report, including ones the verifier did not see. */
  findings: readonly AuditFinding[]
  /** The verifier's report over the subset it examined. */
  report: VerificationReport
}): VerificationClassification {
  const confirmed = new Set(input.report.confirmed.map((finding) => finding.id))
  const unchecked = new Set(input.report.unverified.map((entry) => entry.finding.id))
  const rejected = new Set(input.report.rejected.map((entry) => entry.finding.id))
  return {
    confirmed: [...confirmed].sort(),
    hypothesis: input.findings
      .filter((finding) => !confirmed.has(finding.id) && !unchecked.has(finding.id) && !rejected.has(finding.id))
      .map((finding) => finding.id)
      .sort(),
    unchecked: [...unchecked].sort(),
  }
}

export function formatPrecision(report: VerificationReport): string {
  if (report.precision === null) return "n/a (no decided findings)"
  return `${report.precision.toFixed(2)} (${report.totals.confirmed} confirmed / ${report.totals.rejected} rejected)`
}

export type VerificationTextOptions = TextOptions

/**
 * The verification report. The confirmed findings are rendered by the existing
 * audit report renderer; rejected findings are a separate section with their
 * reason and never appear in the main report.
 */
export function renderVerificationText(report: VerificationReport, options: VerificationTextOptions = {}): string {
  const lines: string[] = []
  lines.push(renderText(report.confirmed, options))
  lines.push("")
  lines.push(
    `verification: ${report.totals.confirmed} confirmed, ${report.totals.rejected} rejected, ${report.totals.unverified} unverified`,
  )
  lines.push(`precision: ${formatPrecision(report)}`)

  if (report.rejected.length > 0) {
    lines.push("")
    lines.push(`rejected (not in the main report): ${report.rejected.length}`)
    for (const item of report.rejected) {
      lines.push("")
      lines.push(
        `  ${item.finding.path}:${item.finding.line}  ${item.finding.language}/${item.finding.ruleId}@${item.finding.ruleVersion}`,
      )
      lines.push(`    message: ${item.finding.message}`)
      lines.push(`    reason: ${item.verdict.reason}`)
      if (item.verdict.evidence.length > 0) {
        lines.push("    evidence:")
        for (const evidence of item.verdict.evidence) lines.push(`      - ${evidence}`)
      }
    }
  }

  if (report.unverified.length > 0) {
    lines.push("")
    lines.push(`unverified (no verdict): ${report.unverified.length}`)
    for (const item of report.unverified) {
      lines.push(`  ${item.finding.path}:${item.finding.line}  ${item.reason}`)
    }
  }

  return redactForLog(lines.join("\n")).text
}

/** JSON payload for `audit verify --json` and machine consumers. */
export function toVerificationJson(report: VerificationReport): Record<string, unknown> {
  return {
    totals: report.totals,
    precision: report.precision,
    confirmed: report.confirmed,
    rejected: report.rejected.map((item) => ({ finding: item.finding, verdict: item.verdict })),
    unverified: report.unverified.map((item) => ({ finding: item.finding, reason: item.reason })),
  }
}

export interface ManualAttestation {
  findingId: string
  verdict: "confirmed" | "rejected"
  evidence: string[]
  reason?: string
  /** Who performed the spot-check. */
  witness: string
  /** ISO timestamp of the spot-check. */
  at: string
}

/**
 * The verifier identity recorded by the independent run. The model may be
 * omitted: it then falls back to `audit.verify.model` or the selected agent's
 * model.
 */
export interface AttestationIdentity {
  agent: string
  model?: string
}

export interface AttestationFile {
  verifier?: AttestationIdentity
  detector?: VerifierIdentity
  attestations: ManualAttestation[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function isIdentity(value: unknown, requireModel: boolean): value is { agent: string; model?: string } {
  if (!isRecord(value) || typeof value.agent !== "string" || value.agent.trim() === "") return false
  if (value.model === undefined) return !requireModel
  return typeof value.model === "string" && value.model.trim() !== ""
}

const ATTESTATION_FIELDS = new Set(["findingId", "verdict", "evidence", "reason", "witness", "at"])

function parseAttestation(value: unknown, index: number): ManualAttestation {
  if (!isRecord(value)) throw new VerificationError(`invalid attestation at index ${index}: expected an object`)
  for (const key of Object.keys(value)) {
    if (!ATTESTATION_FIELDS.has(key)) {
      throw new VerificationError(`invalid attestation at index ${index}: unknown field "${key}"`)
    }
  }
  const findingId = value.findingId
  const verdict = value.verdict
  const evidence = value.evidence
  const reason = value.reason
  const witness = value.witness
  const at = value.at
  if (typeof findingId !== "string" || findingId.trim() === "") {
    throw new VerificationError(`invalid attestation at index ${index}: findingId must be a non-empty string`)
  }
  if (verdict !== "confirmed" && verdict !== "rejected") {
    throw new VerificationError(`invalid attestation at index ${index}: verdict must be confirmed or rejected`)
  }
  if (!Array.isArray(evidence) || evidence.length === 0 || evidence.some((item) => typeof item !== "string" || item.trim() === "")) {
    throw new VerificationError(`invalid attestation at index ${index}: evidence must be a non-empty string array`)
  }
  if (verdict === "rejected" && (typeof reason !== "string" || reason.trim() === "")) {
    throw new VerificationError(`invalid attestation at index ${index}: a rejected finding needs a reason`)
  }
  if (typeof witness !== "string" || witness.trim() === "") {
    throw new VerificationError(`invalid attestation at index ${index}: witness must name who spot-checked`)
  }
  if (typeof at !== "string" || !Number.isFinite(Date.parse(at))) {
    throw new VerificationError(`invalid attestation at index ${index}: at must be an ISO timestamp`)
  }
  return {
    findingId: findingId.trim(),
    verdict,
    evidence: evidence.map((item) => item.trim()),
    ...(typeof reason === "string" && reason.trim() ? { reason: reason.trim() } : {}),
    witness: witness.trim(),
    at,
  }
}

/**
 * Parse a manual attestation file: an array or
 * `{ verifier?, detector?, attestations: [...] }`. Trust-boundary validated.
 */
export function parseAttestationFile(json: string): AttestationFile {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch (error) {
    throw new VerificationError(`invalid attestations JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  const list = Array.isArray(data)
    ? data
    : isRecord(data) && Array.isArray(data.attestations)
      ? data.attestations
      : undefined
  if (!list) throw new VerificationError('expected an array or an object with an "attestations" array')
  const attestations = list.map(parseAttestation)
  const seen = new Set<string>()
  for (const attestation of attestations) {
    if (seen.has(attestation.findingId)) {
      throw new VerificationError(`duplicate attestation for finding ${attestation.findingId}`)
    }
    seen.add(attestation.findingId)
  }
  const file: AttestationFile = { attestations }
  if (isRecord(data)) {
    if (data.verifier !== undefined) {
      if (!isIdentity(data.verifier, false)) throw new VerificationError("invalid verifier identity in attestation file")
      file.verifier = {
        agent: data.verifier.agent.trim(),
        ...(data.verifier.model !== undefined ? { model: data.verifier.model.trim() } : {}),
      }
    }
    if (data.detector !== undefined) {
      if (!isIdentity(data.detector, true)) throw new VerificationError("invalid detector identity in attestation file")
      file.detector = { agent: data.detector.agent.trim(), model: data.detector.model!.trim() }
    }
  }
  return file
}

export class MissingAttestationError extends Error {
  constructor(findingId: string) {
    super(`no attestation for finding ${findingId}`)
    this.name = "MissingAttestationError"
  }
}

/**
 * A verifier backed by recorded manual spot-checks. When repro cannot be
 * automated, a human records the verdict, the evidence and the witness; the
 * verifier report keeps that attestation attached to the verdict.
 */
export function createAttestationRunner(attestations: readonly ManualAttestation[]): VerifierRunner {
  const byId = new Map(attestations.map((attestation) => [attestation.findingId, attestation]))
  return {
    async verify(request) {
      const attestation = byId.get(request.finding.id)
      if (!attestation) throw new MissingAttestationError(request.finding.id)
      return {
        verdict: attestation.verdict,
        evidence: [...attestation.evidence],
        ...(attestation.reason ? { reason: attestation.reason } : {}),
        attestation: { witness: attestation.witness, at: attestation.at },
      }
    },
  }
}

// Keep the default output ceiling visible to callers composing a repro runner.
export { DEFAULT_MAX_OUTPUT_CHARS, DEFAULT_REPRO_TIMEOUT_MS }
