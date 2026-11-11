/**
 * Shared primitives for the deterministic asset detectors.
 *
 * Every asset finding is a `hypothesis`: the detectors prove the pattern, not
 * the intent. Style observations are `info` (report-only); every other asset
 * finding is a `warning` tracked by the assets baseline. None can block a merge.
 */

import { createFinding, type AuditFinding, type FindingSeverity } from "../../../finding"
import type { TrackedTree } from "../tracked"

export const ASSET_RULE_VERSION = "1.0.0"
export const ASSET_REPRO = "nocowboy audit project-audit (asset detector)"

const INFO_ASSET_RULES: ReadonlySet<string> = new Set([
  "asset/css-magic-spacing",
  "asset/css-unused-token",
])

/** 1-based line lookup without splitting the source once per match. */
export class LineIndex {
  private readonly starts: number[] = [0]

  constructor(source: string) {
    for (let index = 0; index < source.length; index++) {
      if (source.charCodeAt(index) === 10) this.starts.push(index + 1)
    }
  }

  at(offset: number): number {
    let low = 0
    let high = this.starts.length - 1
    while (low <= high) {
      const middle = (low + high) >> 1
      if (this.starts[middle] <= offset) low = middle + 1
      else high = middle - 1
    }
    return Math.max(1, low)
  }
}

interface AssetFindingInput {
  ruleId: string
  language: string
  path: string
  line: number
  message: string
  evidence: readonly string[]
  symbol?: string
  severity?: FindingSeverity
}

/** One contract-valid asset finding. */
export function assetFinding(input: AssetFindingInput): AuditFinding {
  return createFinding({
    language: input.language,
    ruleId: input.ruleId,
    ruleVersion: ASSET_RULE_VERSION,
    severity: input.severity ?? (INFO_ASSET_RULES.has(input.ruleId) ? "info" : "warning"),
    confidence: "hypothesis",
    detector: "deterministic",
    path: input.path,
    line: input.line,
    evidence: [...input.evidence],
    repro: ASSET_REPRO,
    message: input.message,
    ...(input.symbol ? { symbol: input.symbol } : {}),
  })
}

export interface ScanContext {
  root: string
  path: string
  source: string
  lines: LineIndex
  language: string
  /** Deterministic path universe; absent in non-git test fixtures. */
  tracked?: TrackedTree
}

export function emit(
  context: ScanContext,
  ruleId: string,
  offset: number,
  message: string,
  evidence: readonly string[],
  symbol?: string,
): AuditFinding {
  return assetFinding({
    ruleId,
    language: context.language,
    path: context.path,
    line: context.lines.at(offset),
    message,
    evidence,
    ...(symbol ? { symbol } : {}),
  })
}

/** Every match of a global pattern, without `lastIndex` leaks between calls. */
export function matches(source: string, pattern: RegExp): RegExpExecArray[] {
  const out: RegExpExecArray[] = []
  const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`)
  let match: RegExpExecArray | null
  while ((match = global.exec(source)) !== null) {
    out.push(match)
    if (match[0] === "") global.lastIndex++
  }
  return out
}

/** The selector that owns an offset, used as a stable finding symbol. */
export function selectorBefore(source: string, offset: number): string {
  const open = source.lastIndexOf("{", offset)
  if (open === -1) return "stylesheet"
  const close = source.lastIndexOf("}", open)
  const selector = source.slice(close + 1, open).trim().replace(/\s+/g, " ")
  return selector || "stylesheet"
}
