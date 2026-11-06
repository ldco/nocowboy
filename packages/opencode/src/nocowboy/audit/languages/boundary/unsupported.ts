/**
 * Frameworks that declare trust boundaries but have no adapter yet.
 *
 * The rule must not pass silently on a framework it cannot read. These markers
 * are cheap and unambiguous; a hit becomes an `unsupported-framework` coverage
 * entry (never a finding, because the rule cannot prove the input is unchecked).
 * Adding a real adapter removes the framework from this catalog and adds it to
 * `adapters.ts` instead.
 */

import { UNSUPPORTED_BOUNDARY_PATTERNS, extensionOf } from "./catalog"
import type { BoundaryFile, UnsupportedBoundary } from "./types"

function lineAt(source: string, offset: number): number {
  let line = 1
  for (let index = 0; index < offset && index < source.length; index += 1) {
    if (source[index] === "\n") line += 1
  }
  return line
}

function lineText(source: string, line: number): string {
  return (source.split(/\r?\n/)[line - 1] ?? "").trim().slice(0, 200)
}

/** Detect boundary markers in a language that has no adapter. */
export function detectUnsupportedBoundaries(file: BoundaryFile): UnsupportedBoundary[] {
  const extension = extensionOf(file.path)
  const out: UnsupportedBoundary[] = []
  const seen = new Set<string>()
  for (const entry of UNSUPPORTED_BOUNDARY_PATTERNS) {
    if (!entry.extensions.includes(extension)) continue
    entry.pattern.lastIndex = 0
    for (const match of file.source.matchAll(entry.pattern)) {
      const line = lineAt(file.source, match.index ?? 0)
      const key = `${entry.framework}\u0000${line}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        path: file.path,
        line,
        language: entry.language,
        kind: entry.kind,
        framework: entry.framework,
        reason: "unsupported-framework",
        evidence: `${file.path}:${line} ${lineText(file.source, line)} (${entry.note})`,
      })
    }
  }
  return out.sort((left, right) => left.line - right.line || left.framework.localeCompare(right.framework))
}
