/**
 * The model boundary for audit context.
 *
 * Audited bytes are somebody's source code, repro output and finding evidence.
 * Before they reach a provider they are reduced to what the model needs:
 *
 *   - secrets: provider tokens, credential assignments, `.env` lines and the
 *     literal values the sandbox knows are secret (`redactForModel`);
 *   - PII: e-mail addresses, Russian-format phone numbers and card numbers.
 *
 * Redaction is deterministic on purpose: two runs over the same input produce
 * the same bytes, so the prompt hash in the report stays comparable. A redaction
 * that cannot run is a refusal of the egress policy, not a silent pass — the
 * router turns a denied domain into `unchecked`.
 */

import { redactForModel, type TextRedaction } from "../sandbox/redaction"

interface PiiPattern {
  pattern: RegExp
  label: string
}

/** Shapes with a stable meaning across sources; kept narrow to avoid eating code. */
const PII_PATTERNS: readonly PiiPattern[] = [
  { pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, label: "email" },
  { pattern: /(?:\+7|8)[\s-]?\(?\d{3}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}\b/g, label: "phone" },
  { pattern: /\b(?:\d{4}[ -]){3}\d{4}\b/g, label: "card" },
]

export interface EgressRedaction extends TextRedaction {
  /** PII values replaced (already counted in `valueRedactions`). */
  piiRedactions: number
}

/**
 * Redact a prompt at the model boundary: secrets first, then PII. The whole
 * result is one deterministic string, so its hash identifies the exact bytes
 * the provider received.
 */
export function redactForEgress(text: string, secrets: readonly string[] = []): EgressRedaction {
  const secretsRedacted = redactForModel(text, secrets)
  let output = secretsRedacted.text
  let piiRedactions = 0
  for (const { pattern, label } of PII_PATTERNS) {
    output = output.replace(pattern, () => {
      piiRedactions += 1
      return `[REDACTED:${label}]`
    })
  }
  return {
    text: output,
    redactions: secretsRedacted.redactions,
    valueRedactions: secretsRedacted.valueRedactions + piiRedactions,
    piiRedactions,
  }
}
