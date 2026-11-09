/**
 * Shared matcher primitives for stack rules.
 *
 * Stack rules read one file and must prove every match with a line number and
 * the matched text. Counting lines is deliberately linear and local: the audit
 * is deterministic and must not depend on a parser the pack did not declare.
 *
 * Pure: source text in, matches out.
 */

import type { StackRuleMatch, StackSource } from "./types"

/** 1-based line number of a string index. */
export function lineAt(source: string, index: number): number {
  let line = 1
  for (let cursor = 0; cursor < index && cursor < source.length; cursor++) {
    if (source.charCodeAt(cursor) === 10) line++
  }
  return line
}

/** The full text of the line containing `index`, trimmed. */
export function lineText(source: string, index: number): string {
  const start = source.lastIndexOf("\n", index - 1) + 1
  const end = source.indexOf("\n", index)
  return source.slice(start, end === -1 ? source.length : end).trim()
}

/** Every match of a global-flagged pattern, with line and evidence. */
export function sourceMatches(source: string, pattern: RegExp): StackRuleMatch[] {
  const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`)
  const out: StackRuleMatch[] = []
  let match: RegExpExecArray | null
  while ((match = global.exec(source)) !== null) {
    out.push({ line: lineAt(source, match.index), evidence: lineText(source, match.index) })
    if (match[0] === "") global.lastIndex++
  }
  return out
}

/** Run a rule body only when its path predicate accepts the file. */
export function whenPath(
  predicate: (path: string) => boolean,
  body: (file: StackSource) => StackRuleMatch[],
): (file: StackSource) => StackRuleMatch[] {
  return (file) => (predicate(file.path) ? body(file) : [])
}

/** A directive (`"use client"` / `'use server'`) at the top of a module. */
export function hasDirective(source: string, directive: string): boolean {
  const first = source.replace(/^\uFEFF/, "").trimStart()
  return new RegExp(`^["']${directive}["']\\s*;?`).test(first)
}

/** A call site: the identifier, its argument span and the 1-based line. */
interface CallSite {
  /** Index of the first character of the callee expression. */
  start: number
  /** Index of the opening delimiter. */
  open: number
  /** Index of the matching closing delimiter, or -1 when unbalanced. */
  close: number
  /** Text between the delimiters. */
  args: string
  /** 1-based line of the callee. */
  line: number
}

function skipQuoted(source: string, start: number): number {
  const quote = source[start]
  for (let index = start + 1; index < source.length; index++) {
    const char = source[index]
    if (char === "\\") {
      index++
      continue
    }
    if (char === quote) return index
  }
  return source.length - 1
}

const CLOSERS: Readonly<Record<string, string>> = { "(": ")", "{": "}", "[": "]" }

/**
 * Index of the delimiter that closes the one at `open`, counting nesting and
 * skipping quoted strings. Returns -1 when the source is unbalanced, so a rule
 * never invents a span it cannot prove.
 */
export function matchingClose(source: string, open: number): number {
  const opener = source[open]
  const closer = opener ? CLOSERS[opener] : undefined
  if (!closer) return -1
  let depth = 0
  for (let index = open; index < source.length; index++) {
    const char = source[index]
    if (char === '"' || char === "'" || char === "`") {
      index = skipQuoted(source, index)
      continue
    }
    if (char === opener) depth++
    else if (char === closer) {
      depth--
      if (depth === 0) return index
    }
  }
  return -1
}

/** Every `name(` call site in a file, with a balanced argument span. */
export function callSites(source: string, name: string): CallSite[] {
  const out: CallSite[] = []
  const pattern = new RegExp(`\\b${name}\\s*\\(`, "g")
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source)) !== null) {
    const open = match.index + match[0].length - 1
    const close = matchingClose(source, open)
    if (close === -1) continue
    out.push({
      start: match.index,
      open,
      close,
      args: source.slice(open + 1, close),
      line: lineAt(source, match.index),
    })
    pattern.lastIndex = close + 1
  }
  return out
}

/** Every match of a pattern whose text ends at the opening `(`. */
export function patternCalls(source: string, pattern: RegExp): CallSite[] {
  const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`)
  const out: CallSite[] = []
  let match: RegExpExecArray | null
  while ((match = global.exec(source)) !== null) {
    if (match[0].length === 0) {
      global.lastIndex++
      continue
    }
    const open = match.index + match[0].length - 1
    if (source[open] !== "(") continue
    const close = matchingClose(source, open)
    if (close === -1) continue
    out.push({
      start: match.index,
      open,
      close,
      args: source.slice(open + 1, close),
      line: lineAt(source, match.index),
    })
    global.lastIndex = close + 1
  }
  return out
}

/** Number of top-level arguments in a call's argument text. */
export function argumentCount(args: string): number {
  let depth = 0
  let count = args.trim() === "" ? 0 : 1
  for (let index = 0; index < args.length; index++) {
    const char = args[index]
    if (char === '"' || char === "'" || char === "`") {
      index = skipQuoted(args, index)
      continue
    }
    if (char === "(" || char === "{" || char === "[") depth++
    else if (char === ")" || char === "}" || char === "]") depth--
    else if (char === "," && depth === 0) count++
  }
  return count
}

/**
 * Top-level comma-separated parts of an argument list. Quoted strings and
 * nested delimiters stay whole, so a rule can tell the collection argument of
 * `Enum.map/2` from the function that runs per element.
 */
export function splitTopLevel(args: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < args.length; index++) {
    const char = args[index]
    if (char === '"' || char === "'" || char === "`") {
      index = skipQuoted(args, index)
      continue
    }
    if (char === "(" || char === "{" || char === "[" || char === "<") depth++
    else if (char === ")" || char === "}" || char === "]" || char === ">") {
      // `->` and `=>` are arrows, not generic closers; a `>` that opens no
      // bracket must not drive the depth negative and swallow later commas.
      if ((char === ">" && (args[index - 1] === "-" || args[index - 1] === "=")) || depth === 0) continue
      depth--
    } else if (char === "," && depth === 0) {
      out.push(args.slice(start, index).trim())
      start = index + 1
    }
  }
  const tail = args.slice(start).trim()
  if (tail) out.push(tail)
  return out
}

/**
 * Body text of every block whose opening brace matches `pattern`. The pattern
 * must end at the `{`; a rule scans a loop or middleware body with balanced
 * braces instead of a `[^}]*` guess.
 */
export function blockBodies(
  source: string,
  pattern: RegExp,
): { body: string; start: number; open: number; close: number; line: number }[] {
  const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`)
  const out: { body: string; start: number; open: number; close: number; line: number }[] = []
  let match: RegExpExecArray | null
  while ((match = global.exec(source)) !== null) {
    const open = match.index + match[0].length - 1
    if (source[open] !== "{") continue
    const close = matchingClose(source, open)
    if (close === -1) continue
    out.push({
      body: source.slice(open + 1, close),
      start: match.index,
      open,
      close,
      line: lineAt(source, match.index),
    })
    global.lastIndex = close + 1
  }
  return out
}
