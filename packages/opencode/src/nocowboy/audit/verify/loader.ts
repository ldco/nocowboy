/**
 * Findings payload loader for the live verifier.
 *
 * `audit verify` without `--attestations` has to know which detector produced
 * the claims before it can prove that the verifier is independent. The findings
 * payload may carry that identity in its envelope:
 *
 *   { "detector": { "agent": "audit-semantic", "model": "provider/model" },
 *     "findings": [ ... ] }
 *
 * The findings themselves keep the strict `AuditFinding` contract; only the
 * envelope gains one optional, validated field. An invalid detector identity
 * fails loudly instead of being guessed, because independence is structural.
 */

import { parseFindingsValue, type AuditFinding } from "../finding"
import { VerificationError, type VerifierIdentity } from "./verifier"

interface FindingsPayload {
  findings: AuditFinding[]
  detector?: VerifierIdentity
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/** Validate a detector identity object at the trust boundary. */
export function parseDetectorIdentityObject(value: unknown): VerifierIdentity {
  if (!isRecord(value)) {
    throw new VerificationError('invalid detector identity: expected an object with "agent" and "model"')
  }
  const agent = value.agent
  const model = value.model
  if (typeof agent !== "string" || agent.trim() === "") {
    throw new VerificationError('invalid detector identity: "agent" must be a non-empty string')
  }
  if (typeof model !== "string" || model.trim() === "") {
    throw new VerificationError('invalid detector identity: "model" must be a non-empty string')
  }
  return { agent: agent.trim(), model: model.trim() }
}

/**
 * Parse the compact `--detector <agent>:<provider/model>` form. The first colon
 * separates the agent from the model, so a model that itself contains `/` is
 * preserved.
 */
export function parseDetectorIdentity(text: string): VerifierIdentity {
  const trimmed = text.trim()
  const separator = trimmed.indexOf(":")
  if (separator <= 0 || separator >= trimmed.length - 1) {
    throw new VerificationError(`invalid --detector "${text}": expected <agent>:<provider/model>`)
  }
  const agent = trimmed.slice(0, separator).trim()
  const model = trimmed.slice(separator + 1).trim()
  if (!agent || !model) {
    throw new VerificationError(`invalid --detector "${text}": expected <agent>:<provider/model>`)
  }
  return { agent, model }
}

/**
 * Parse a findings payload (array or `{ findings, detector? }`) and extract the
 * optional detector identity. The findings array is validated by the same
 * function every other audit command uses.
 */
export function parseFindingsPayload(json: string): FindingsPayload {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new VerificationError(`invalid findings JSON: ${reason}`)
  }
  const findings = parseFindingsValue(data)
  if (isRecord(data) && data.detector !== undefined) {
    return { findings, detector: parseDetectorIdentityObject(data.detector) }
  }
  return { findings }
}
