/**
 * Secret redaction for source excerpts.
 *
 * The context engine is the first audit component that copies real source into
 * a model prompt. A secret that reached the graph as a symbol is harmless; the
 * same secret quoted in a snippet is not. Redaction therefore runs before any
 * byte is counted against the budget, and it fails closed: when a line matches
 * a secret pattern the whole line content is replaced, because a partial mask
 * (`sk_…`) still leaks the prefix and the surrounding value.
 *
 * Comments are redacted too. The write-time secret scanner deliberately skips
 * comment lines (a commented-out key is not a finding), but a prompt does not
 * get that trust: a key in a comment is still a key.
 */

interface SecretPattern {
  pattern: RegExp
  label: string
}

/** Provider-token and literal-assignment patterns. */
const SECRET_PATTERNS: readonly SecretPattern[] = [
  { pattern: /\bsk-[A-Za-z0-9_-]{16,}/, label: "api-key" },
  { pattern: /\b(?:sk|pk)_(?:live|test)?_?[a-fA-F0-9]{16,}/, label: "api-key" },
  { pattern: /AIza[0-9A-Za-z_-]{35}/, label: "google-api-key" },
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}/, label: "github-token" },
  { pattern: /github_pat_[A-Za-z0-9_]{20,}/, label: "github-token" },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/, label: "aws-access-key" },
  { pattern: /(?:azure|aws|gcp|google|github|gitlab|openai|anthropic|stripe|slack|discord|telegram)[A-Za-z0-9_-]*(?:key|token|secret)\s*[:=]\s*["'`]?[A-Za-z0-9_\-./+=]{12,}/i, label: "provider-credential" },
  {
    pattern:
      /(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|private[_-]?key|access[_-]?key|client[_-]?secret|auth[_-]?token|jwt[_-]?secret)\s*["']?\s*[:=]\s*["'`]?[A-Za-z0-9_\-./+=]{8,}/i,
    label: "credential",
  },
  { pattern: /\bBearer\s+[A-Za-z0-9._-]{16,}/, label: "bearer-token" },
  { pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s/@]+@/i, label: "url-credentials" },
  { pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/, label: "private-key" },
  { pattern: /-----BEGIN CERTIFICATE-----/, label: "certificate" },
]

/** Environment-style names whose value is a secret by construction. */
const SECRET_ENV_NAME = /(?:^|_)(?:SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY|ACCESS_KEY|CREDENTIALS?)(?:_|$)/i
const ENV_ASSIGNMENT = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/

export interface RedactionResult {
  text: string
  /** Number of lines whose content was replaced. */
  redactions: number
}

function redactLine(line: string, label: string): string {
  const indent = /^\s*/.exec(line)?.[0] ?? ""
  return `${indent}[REDACTED:${label}]`
}

function envSecretLabel(line: string): string | undefined {
  const match = ENV_ASSIGNMENT.exec(line)
  if (!match) return undefined
  const name = match[1] ?? ""
  const value = (match[2] ?? "").trim()
  if (!value) return undefined
  if (/^(?:""|''|null|undefined|~)$/.test(value)) return undefined
  return SECRET_ENV_NAME.test(name) ? "env-secret" : undefined
}

/**
 * Replace every secret-looking line with a stable marker. The replacement is
 * deterministic (`[REDACTED:<label>]`), so two runs over the same source produce
 * byte-identical context and the same hash.
 */
export function redactSecrets(text: string): RedactionResult {
  let redactions = 0
  let inPrivateKey = false
  const lines = text.split("\n").map((line) => {
    if (inPrivateKey) {
      redactions += 1
      const done = /-----END [A-Z ]*KEY-----/.test(line)
      if (done) inPrivateKey = false
      return redactLine(line, "private-key")
    }
    for (const entry of SECRET_PATTERNS) {
      if (!entry.pattern.test(line)) continue
      redactions += 1
      if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line)) inPrivateKey = true
      return redactLine(line, entry.label)
    }
    const envLabel = envSecretLabel(line)
    if (envLabel) {
      redactions += 1
      return redactLine(line, envLabel)
    }
    return line
  })
  return { text: lines.join("\n"), redactions }
}
