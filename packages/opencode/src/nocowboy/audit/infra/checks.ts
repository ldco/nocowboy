/**
 * Deterministic primitives shared by every devops adapter.
 *
 * Adapters read configuration text; they never execute it. A finding therefore
 * carries two kinds of evidence: the exact `file:line` observation and the
 * documented config check that produced it. External validators (`nginx -t`,
 * `hadolint`, `kubeconform`, `actionlint`) are probed separately
 * (`validators.ts`) and their real output is attached only when the binary is
 * actually available — audit evidence is never fabricated.
 *
 * Config files use `#` line comments (Dockerfile, compose, nginx, traefik YAML,
 * HAPROXY, systemd). `maskHashComments` blanks comment bodies while preserving
 * offsets, so a `latest` mentioned in a comment cannot fire a rule.
 */

import { createFinding, type AuditFinding, type FindingSeverity } from "../finding"
import { lineAt } from "../contract/text"
import { normalizePath } from "../contract/domain/source"
import { INFRA_LANGUAGE, INFRA_REPRO, INFRA_RULE_VERSION } from "./rules"

interface InfraFindingInput {
  ruleId: string
  path: string
  /** 1-based line of the observation. */
  line: number
  message: string
  /** First item is the concrete observation; the rest is extra evidence. */
  evidence: string[]
  symbol?: string
  severity?: FindingSeverity
}

/** Build a devops finding with `file:line` and the documented config check. */
export function infraFinding(input: InfraFindingInput): AuditFinding {
  const path = normalizePath(input.path)
  const line = Number.isInteger(input.line) && input.line >= 1 ? input.line : 1
  const observation = input.evidence[0] ?? input.message
  return createFinding({
    language: INFRA_LANGUAGE,
    ruleId: input.ruleId,
    ruleVersion: INFRA_RULE_VERSION,
    severity: input.severity ?? "warning",
    confidence: "hypothesis",
    detector: "deterministic",
    path,
    line,
    evidence: [
      `${path}:${line} — ${observation}`,
      `config check: ${input.ruleId} (deterministic read of ${path})`,
      ...input.evidence.slice(1),
    ],
    repro: INFRA_REPRO,
    message: input.message,
    ...(input.symbol ? { symbol: input.symbol } : {}),
  })
}

/** Every match of `pattern` with its 1-based line, in source order. */
export function allLineMatches(source: string, pattern: RegExp): Array<{ index: number; line: number; match: RegExpExecArray }> {
  const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`)
  const out: Array<{ index: number; line: number; match: RegExpExecArray }> = []
  let match: RegExpExecArray | null
  while ((match = global.exec(source)) !== null) {
    if (match.index === undefined) continue
    out.push({ index: match.index, line: lineAt(source, match.index), match })
    if (match[0] === "") global.lastIndex++
  }
  return out
}

/**
 * Blank `#` comment bodies, preserving length and newlines.
 *
 * Quoted strings are skipped so a `#` inside a value is not treated as a
 * comment. This is a config-file mask, not a language parser: adapters still
 * anchor every finding to the raw source.
 */
export function maskHashComments(source: string): string {
  const chars = [...source]
  let quote: string | null = null
  for (let index = 0; index < chars.length; index++) {
    const char = chars[index]
    if (quote) {
      if (char === "\\") {
        index++
        continue
      }
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char !== "#") continue
    while (index < chars.length && chars[index] !== "\n") {
      chars[index] = " "
      index++
    }
  }
  return chars.join("")
}

/** The brace block starting at `openIndex`, braces included. */
export function configBlock(source: string, openIndex: number, open = "{", close = "}"): string | undefined {
  if (source.charAt(openIndex) !== open) return undefined
  let depth = 0
  for (let index = openIndex; index < source.length; index++) {
    const char = source.charAt(index)
    if (char === open) depth++
    else if (char === close) {
      depth--
      if (depth === 0) return source.slice(openIndex, index + 1)
    }
  }
  return undefined
}
