/**
 * Shared matcher primitives.
 *
 * Every pack rule is a function over source text. These helpers keep the rules
 * deterministic and small: offset -> line, quoted-string aware bracket
 * scanning, and a regex iterator that reports the line and the matched snippet.
 */

import type { RuleMatch } from "./types"

function lineOffsets(source: string): number[] {
  const offsets = [0]
  for (let index = 0; index < source.length; index += 1) {
    if (source.charCodeAt(index) === 10) offsets.push(index + 1)
  }
  return offsets
}

/** 1-based line for a character offset. */
export function lineAt(offsets: readonly number[], index: number): number {
  let low = 0
  let high = offsets.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (offsets[mid] <= index) low = mid
    else high = mid - 1
  }
  return low + 1
}

/** First line of the snippet at `index`, trimmed, capped for evidence. */
export function snippetAt(source: string, index: number): string {
  const end = source.indexOf("\n", index)
  const line = source.slice(index, end === -1 ? source.length : end).trim()
  return line.slice(0, 160)
}

/** Iterate a regex over the whole source, yielding line + snippet matches. */
export function matchRegex(source: string, pattern: RegExp): RuleMatch[] {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`
  const expression = new RegExp(pattern.source, flags)
  const offsets = lineOffsets(source)
  const matches: RuleMatch[] = []
  for (;;) {
    const match = expression.exec(source)
    if (!match) break
    const index = match.index
    if (match[0] === "") expression.lastIndex += 1
    matches.push({
      line: lineAt(offsets, index),
      evidence: snippetAt(source, index),
    })
  }
  return matches
}

/** Custom matcher over offsets; builds the same line/evidence pair. */
export function matchAt(source: string, index: number, detail?: (snippet: string) => string): RuleMatch {
  const snippet = snippetAt(source, index)
  return {
    line: lineAt(lineOffsets(source), index),
    evidence: detail ? detail(snippet) : snippet,
  }
}

/**
 * Index of the bracket matching `openIndex`, skipping quoted strings.
 * Returns -1 when the bracket is unbalanced.
 */
export function findBalanced(
  source: string,
  openIndex: number,
  open: "(" | "{" | "[",
  close: ")" | "}" | "]",
): number {
  let depth = 0
  let quote: string | undefined
  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index]
    if (quote) {
      if (char === "\\") {
        index += 1
        continue
      }
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char
      continue
    }
    if (char === open) depth += 1
    else if (char === close) {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

/** All regex matches as absolute offsets, for callers that need context. */
export function scanRegex(source: string, pattern: RegExp): Array<{ index: number; text: string }> {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`
  const expression = new RegExp(pattern.source, flags)
  const out: Array<{ index: number; text: string }> = []
  for (;;) {
    const match = expression.exec(source)
    if (!match) break
    out.push({ index: match.index, text: match[0] })
    if (match[0] === "") expression.lastIndex += 1
  }
  return out
}
