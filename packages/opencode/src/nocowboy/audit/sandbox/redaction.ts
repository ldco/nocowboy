/**
 * Secret redaction for the audit boundary.
 *
 * Two boundaries matter:
 *
 *   - before the model: audited source, repro output and a finding claim are
 *     external bytes; a secret in them reaches a provider unless it is removed
 *     first;
 *   - before the log/report: the same bytes are persisted in a verification
 *     artifact or surfaced in a TUI line.
 *
 * context/secrets.ts already knows provider-token and credential shapes. This
 * module adds the second half: literal values the sandbox knows are secret (the
 * variables it scrubbed from the environment) are removed even when their value
 * does not look like a token. Replacing a value of four characters or fewer is
 * useless noise, so those are left to the pattern matcher.
 */

import { redactSecrets, type RedactionResult } from "../context/secrets"

/** Replacement marker for a literal secret value. */
export const REDACTED_VALUE = "[REDACTED:secret-value]"

export interface TextRedaction extends RedactionResult {
  /** Number of literal secret values replaced (not lines). */
  valueRedactions: number
}

function asLiteral(value: string): string | undefined {
  const trimmed = value.trim()
  return trimmed.length >= 4 ? trimmed : undefined
}

/**
 * Redact a text for a log/report. Pattern matches run first (a line-shaped
 * credential), then every supplied literal value is replaced wherever it
 * appears. Literal values are applied longest-first so a secret that contains
 * another secret is fully removed.
 */
export function redactForLog(text: string, secrets: readonly string[] = []): TextRedaction {
  const patterns = redactSecrets(text)
  let output = patterns.text
  let valueRedactions = 0
  const literals = [...new Set(secrets.map(asLiteral).filter((value): value is string => value !== undefined))].sort(
    (left, right) => right.length - left.length || left.localeCompare(right),
  )
  for (const secret of literals) {
    if (!output.includes(secret)) continue
    valueRedactions += output.split(secret).length - 1
    output = output.split(secret).join(REDACTED_VALUE)
  }
  return { text: output, redactions: patterns.redactions, valueRedactions }
}

/** The model boundary has the same rule; the distinct name states the intent. */
export function redactForModel(text: string, secrets: readonly string[] = []): TextRedaction {
  return redactForLog(text, secrets)
}

/** Values of the named environment variables, for literal redaction. */
export function collectSecretValues(env: Record<string, string | undefined>, names: readonly string[]): string[] {
  const values: string[] = []
  for (const name of names) {
    const value = env[name]
    const literal = value ? asLiteral(value) : undefined
    if (literal) values.push(literal)
  }
  return [...new Set(values)].sort((left, right) => right.length - left.length || left.localeCompare(right))
}

/**
 * Redact the text-bearing fields of a repro/verification result. Generic over
 * the result shape so the verifier does not import the repro module and the
 * sandbox module stays independent of the verifier.
 */
export function redactReproText<
  T extends { command?: string; stdout: string; stderr: string; blockedReason?: string },
>(result: T, secrets: readonly string[] = []): T {
  return {
    ...result,
    ...(result.command !== undefined ? { command: redactForLog(result.command, secrets).text } : {}),
    stdout: redactForLog(result.stdout, secrets).text,
    stderr: redactForLog(result.stderr, secrets).text,
    ...(result.blockedReason !== undefined ? { blockedReason: redactForLog(result.blockedReason, secrets).text } : {}),
  }
}
