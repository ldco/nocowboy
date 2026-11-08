/**
 * Source-text primitives shared by the API and database adapters.
 *
 * Every domain adapter is a structural read: it parses declarations, never
 * executes code. Regex matching alone produces false positives inside strings
 * and comments, so adapters match against a masked copy of the source whose
 * string and comment bodies are blanks of the same length. Offsets are thereby
 * preserved, while a `DROP TABLE` that is only a log message cannot fire.
 */

export { balancedRegion, lineAt, splitTopLevel } from "../text"
export type { SourceFile } from "./types"

/** Normalize a repository path to forward slashes without a leading `./`. */
export function normalizePath(path: string): string {
  return path.trim().replace(/\\/g, "/").replace(/^\.\//, "")
}

export function baseName(path: string): string {
  const normalized = normalizePath(path)
  return normalized.slice(normalized.lastIndexOf("/") + 1)
}

export function extensionOf(path: string): string {
  const base = baseName(path)
  const dot = base.lastIndexOf(".")
  return dot === -1 || dot === base.length - 1 ? "" : base.slice(dot + 1).toLowerCase()
}

/** First capture group of every match of a global-or-not pattern. */
export function matches(source: string, pattern: RegExp): RegExpExecArray[] {
  const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`)
  const out: RegExpExecArray[] = []
  let match: RegExpExecArray | null
  while ((match = global.exec(source)) !== null) {
    out.push(match)
    if (match[0] === "") global.lastIndex++
  }
  return out
}

/** The brace block that starts at `openIndex` (`{` … `}`), braces included. */
export function braceBlock(mask: string, openIndex: number): string | undefined {
  if (mask.charAt(openIndex) !== "{") return undefined
  let depth = 0
  for (let index = openIndex; index < mask.length; index++) {
    const ch = mask.charAt(index)
    if (ch === "{") depth++
    else if (ch === "}") {
      depth--
      if (depth === 0) return mask.slice(openIndex, index + 1)
    }
  }
  return undefined
}

/**
 * The indentation-delimited block that follows a Python/Ruby `:` header.
 * Returns the block body without the header line.
 */
export function indentedBlock(source: string, headerIndex: number): string | undefined {
  const lineEnd = source.indexOf("\n", headerIndex)
  if (lineEnd === -1) return undefined
  const headerLine = source.slice(source.lastIndexOf("\n", headerIndex) + 1, lineEnd)
  const headerIndent = headerLine.length - headerLine.trimStart().length
  let cursor = lineEnd + 1
  const bodyStart = cursor
  while (cursor <= source.length) {
    const nextEnd = source.indexOf("\n", cursor)
    const stop = nextEnd === -1 ? source.length : nextEnd
    const line = source.slice(cursor, stop)
    if (line.trim() !== "") {
      const indent = line.length - line.trimStart().length
      if (indent <= headerIndent) break
    }
    if (nextEnd === -1) {
      cursor = source.length + 1
      break
    }
    cursor = nextEnd + 1
  }
  return source.slice(bodyStart, Math.min(cursor, source.length))
}

/** Whether a path lives in a migration directory (any common convention). */
export function isMigrationPath(path: string): boolean {
  const segments = normalizePath(path).toLowerCase().split("/")
  return segments.some((segment) =>
    ["migration", "migrations", "migrate", "alembic", "db/migrate", "versions"].includes(segment),
  )
}
