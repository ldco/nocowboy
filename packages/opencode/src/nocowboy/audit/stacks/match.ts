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
