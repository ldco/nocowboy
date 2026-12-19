/**
 * Token normalization and exclude-path matching for the duplication rule.
 *
 * Kept apart from `duplication.ts` so the scan helpers and the public detector
 * stay within the structure budget; `duplication.ts` re-exports the public
 * pieces unchanged.
 */

import type { AstToken } from "@nocowboy/indexing"

/** Extensions handed to the AST tokenizer and the rule's language. */
export const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"] as const

/** Literal node types that carry no structure of their own. */
const LITERAL_TYPES = new Set([
  "string_fragment",
  "escape_sequence",
  "number",
  "integer",
  "float",
  "regex",
  "true",
  "false",
  "null",
  "undefined",
  "none",
  "nil",
])

const LITERAL_SUFFIX = "_literal"
const IDENTIFIER_SUFFIX = "_identifier"
const COMMENT_SUFFIX = "_comment"

export interface NormalizedToken {
  /** Normalized node type: structure preserved, names/literals placeholdered. */
  type: string
  /** 1-based start line. */
  line: number
  /** 1-based end line. */
  endLine: number
}

function isCommentType(type: string): boolean {
  return type === "comment" || type.endsWith(COMMENT_SUFFIX)
}

function isIdentifierType(type: string): boolean {
  return type === "identifier" || type.endsWith(IDENTIFIER_SUFFIX)
}

function isLiteralToken(token: AstToken): boolean {
  if (LITERAL_TYPES.has(token.type)) return true
  if (token.type.endsWith(LITERAL_SUFFIX)) return true
  // A container string/template string keeps its interpolation and escape
  // structure; only a childless one is an opaque literal.
  if (token.hasChildren) return false
  return token.type === "string" || token.type === "template_string"
}

/**
 * Normalize a raw AST token stream. Identifiers collapse to one placeholder,
 * literals to another, comments disappear; structural node types are kept
 * verbatim. This is the only place names and values are erased.
 */
export function normalizeAstTokens(tokens: readonly AstToken[]): NormalizedToken[] {
  const normalized: NormalizedToken[] = []
  for (const token of tokens) {
    if (isCommentType(token.type)) continue
    const type = isIdentifierType(token.type)
      ? "$identifier"
      : isLiteralToken(token)
        ? "$literal"
        : token.type
    normalized.push({ type, line: token.line, endLine: token.endLine })
  }
  return normalized
}

const globCache = new Map<string, RegExp>()

function escapeRegExp(value: string): string {
  return value.replace(/[\\^$+.()|{}[\]]/g, "\\$&")
}

/** Translate a gitignore-style glob (`**`, `*`, `?`) into an anchored RegExp. */
function globToRegExp(pattern: string): RegExp {
  const cached = globCache.get(pattern)
  if (cached) return cached
  let source = "^"
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]!
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        index++
        if (pattern[index + 1] === "/") {
          index++
          source += "(?:.*/)?"
        } else {
          source += ".*"
        }
      } else {
        source += "[^/]*"
      }
    } else if (char === "?") {
      source += "[^/]"
    } else {
      source += escapeRegExp(char)
    }
  }
  const regexp = new RegExp(source + "$")
  globCache.set(pattern, regexp)
  return regexp
}

/** True when a repository-relative path matches an exclude glob. */
export function isExcludedPath(path: string, patterns: readonly string[]): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "")
  return patterns.some((pattern) => globToRegExp(pattern).test(normalized))
}
