/**
 * Audit proof — the part of the report that makes isolation checkable.
 *
 * A finding is only as trustworthy as the run that produced it. The proof
 * records exactly what the reader needs to challenge that run:
 *
 *   - the sandbox mode and the source/temp mount it implies;
 *   - the network policy and the names scrubbed from the environment;
 *   - the effective tool permission (read-only, the bash allowlist);
 *   - the detector and verifier identities, with independence asserted;
 *   - the repro command, its exit, and the tree hash before/after.
 *
 * Two fail-closed rules are enforced here rather than documented:
 *
 *   - a risk: high item cannot carry a git proof (files-only isolation) and
 *     an off proof needs a valid human waiver;
 *   - a confirmation cannot claim a repro proof unless the repro completed and
 *     the tree hash did not change (or a human attestation is recorded).
 */

import { validateWaiver } from "@/nocowboy/sandbox/policy"
import type { ReproResult } from "../verify/repro"
import {
  modelVendor,
  validateVerifierConfig,
  type VerifierConfig,
  type VerifierIdentity,
} from "../verify/verifier"
import type { AuditSandboxProfile } from "./profile"

export interface AuditProofModel {
  agent: string
  /** provider/model. */
  model: string
  /** Model family/vendor used for the independence rule. */
  vendor: string
}

export interface AuditReproProof {
  command: string
  status: ReproResult["status"]
  exitCode: number | null
  /** Git tree fingerprint before the repro; null when unavailable. */
  treeHashBefore: string | null
  /** Git tree fingerprint after the repro; null when unavailable. */
  treeHashAfter: string | null
}

export interface AuditProofAttestation {
  witness: string
  at: string
}

export interface AuditProof {
  sandbox: {
    mode: AuditSandboxProfile["mode"]
    source: AuditSandboxProfile["source"]
    network: { mode: string; allow: string[] }
    env_scrubbed: string[]
    temp: AuditSandboxProfile["temp"]
    limits: AuditSandboxProfile["limits"]
    waiver?: NonNullable<AuditSandboxProfile["waiver"]>
  }
  tool_permissions: {
    read_only: true
    denied_tools: string[]
    allowed_bash: string[]
    denied_bash: string[]
  }
  /** Identity that produced the claim. */
  detector: AuditProofModel
  /** Independent identity that decided the claim. */
  verifier: AuditProofModel & { independent: true; sees_detector_reasoning: false }
  repro?: AuditReproProof
  attestation?: AuditProofAttestation
  redaction: { before_model: true; before_log: true }
}

export class AuditProofError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AuditProofError"
  }
}

function identity(value: VerifierIdentity): AuditProofModel {
  return {
    agent: value.agent.trim(),
    model: value.model.trim(),
    vendor: modelVendor(value.model),
  }
}

export interface BuildAuditProofInput {
  profile: AuditSandboxProfile
  /** risk: high is checked against the resolved sandbox mode. */
  risk?: "high"
  detector: VerifierIdentity
  verifier: VerifierConfig
  /** The repro the verifier ran, when it ran one. */
  repro?: Pick<ReproResult, "command" | "status" | "exitCode">
  treeHashBefore?: string
  treeHashAfter?: string
  /** Required when no completed repro is available. */
  attestation?: AuditProofAttestation
  now?: Date
}

function validateProofProfile(input: BuildAuditProofInput): void {
  const profile = input.profile
  if (profile.mode === "off") {
    const waiver = validateWaiver(profile.waiver, input.now)
    if (!waiver.ok) throw new AuditProofError("sandbox is off without a valid human waiver: " + waiver.error)
  }
  if (input.risk === "high" && profile.mode === "git") {
    throw new AuditProofError(
      "risk: high cannot be audited with a git-only sandbox: the source mount is copy-on-write but execution is not isolated",
    )
  }
  const verifierProblems = validateVerifierConfig(input.verifier)
  if (verifierProblems.length > 0) throw new AuditProofError("the verifier is not independent and read-only: " + verifierProblems.join("; "))
}
function validateProofEvidence(input: BuildAuditProofInput): void {
  const { repro, attestation } = input
  if (!repro) {
    if (!attestation) throw new AuditProofError("no repro was run and no human attestation was recorded: there is no proof")
    return
  }
  if (repro.status !== "completed") throw new AuditProofError("a repro proof requires a completed repro; got status " + repro.status)
  if (repro.exitCode === null) throw new AuditProofError("a completed repro proof requires an exit code")
  if (input.treeHashBefore === undefined || input.treeHashAfter === undefined) {
    if (!attestation) {
      throw new AuditProofError(
        "a repro proof requires the tree hash before and after the run (or a human attestation when the hash is unavailable)",
      )
    }
  } else if (input.treeHashBefore !== input.treeHashAfter) {
    throw new AuditProofError("the repro changed the tree hash; a verification run must be read-only")
  }
}
/**
 * Build and validate the proof. Throws AuditProofError rather than emitting a
 * proof the report would present as stronger than it is.
 */
export function buildAuditProof(input: BuildAuditProofInput): AuditProof {
  validateProofProfile(input)
  validateProofEvidence(input)
  const { profile, repro, attestation } = input
  return {
    sandbox: {
      mode: profile.mode,
      source: profile.source,
      network: { mode: profile.network.mode, allow: [...profile.network.allow] },
      env_scrubbed: [...profile.env_scrubbed],
      temp: { ...profile.temp },
      limits: { ...profile.limits },
      ...(profile.waiver ? { waiver: { ...profile.waiver } } : {}),
    },
    tool_permissions: {
      read_only: true,
      denied_tools: [...profile.permission.denied_tools],
      allowed_bash: [...profile.permission.allowed_bash],
      denied_bash: [...profile.permission.denied_bash],
    },
    detector: identity(input.detector),
    verifier: {
      ...identity(input.verifier.verifier),
      independent: true,
      sees_detector_reasoning: false,
    },
    ...(repro
      ? {
          repro: {
            command: repro.command,
            status: repro.status,
            exitCode: repro.exitCode,
            treeHashBefore: input.treeHashBefore ?? null,
            treeHashAfter: input.treeHashAfter ?? null,
          },
        }
      : {}),
    ...(attestation ? { attestation: { ...attestation } } : {}),
    redaction: { before_model: true, before_log: true },
  }
}

function code(value: string): string {
  const tick = String.fromCharCode(96)
  return tick + value.replaceAll(tick, String.fromCharCode(39)) + tick
}

function list(values: readonly string[]): string {
  return values.length > 0 ? values.map(code).join(", ") : "none"
}

/** Markdown section for the audit report. Pure and stable. */
export function renderAuditProof(proof: AuditProof): string {
  const lines: string[] = []
  lines.push("## Audit sandbox and trust boundary")
  lines.push("")
  lines.push(
    "- Sandbox: " + code(proof.sandbox.mode) +
      "; source " + code(proof.sandbox.source) +
      "; temp " + code(proof.sandbox.temp.mode + ":" + proof.sandbox.temp.path),
  )
  lines.push(
    "- Limits: command " + proof.sandbox.limits.commandTimeoutMs +
      "ms, repro " + proof.sandbox.limits.reproTimeoutMs +
      "ms, output " + proof.sandbox.limits.maxOutputChars + " chars",
  )
  lines.push("- Network: " + code(proof.sandbox.network.mode) + " — allowlist " + list(proof.sandbox.network.allow))
  lines.push("- Env scrubbed: " + list(proof.sandbox.env_scrubbed))
  lines.push("- Tool permissions: read-only; denied tools " + list(proof.tool_permissions.denied_tools))
  lines.push(
    "- Bash: " + proof.tool_permissions.allowed_bash.length + " allowed pattern(s); " +
      proof.tool_permissions.denied_bash.length + " denied pattern(s)",
  )
  lines.push(
    "- Detector: " + code(proof.detector.agent) + " model " + code(proof.detector.model) + " (vendor " + code(proof.detector.vendor) + ")",
  )
  lines.push(
    "- Verifier: " + code(proof.verifier.agent) + " model " + code(proof.verifier.model) + " (vendor " + code(proof.verifier.vendor) + "); independent; detector reasoning not shared",
  )
  if (proof.sandbox.waiver) {
    lines.push(
      "- Waiver: owner " + code(proof.sandbox.waiver.owner) + ", reason " +
        code(proof.sandbox.waiver.reason) + ", expires " + code(proof.sandbox.waiver.expires),
    )
  }
  lines.push(
    "- Redaction: before model " + (proof.redaction.before_model ? "yes" : "no") +
      "; before log " + (proof.redaction.before_log ? "yes" : "no"),
  )
  if (proof.repro) {
    const unchanged =
      proof.repro.treeHashBefore !== null &&
      proof.repro.treeHashAfter !== null &&
      proof.repro.treeHashBefore === proof.repro.treeHashAfter
    lines.push(
      "- Repro: " + code(proof.repro.command) + "; status " + code(proof.repro.status) +
        "; exit " + proof.repro.exitCode + "; tree hash " +
        (proof.repro.treeHashBefore ?? "unavailable") + " to " +
        (proof.repro.treeHashAfter ?? "unavailable") +
        (unchanged ? " (unchanged)" : " (hash unavailable or changed)"),
    )
  }
  if (proof.attestation) {
    lines.push("- Attestation: witness " + code(proof.attestation.witness) + " at " + code(proof.attestation.at))
  }
  return lines.join("\n")
}
