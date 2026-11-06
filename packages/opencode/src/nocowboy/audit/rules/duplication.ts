/**
 * Normalized-AST duplicate detector.
 *
 * Text search catches formatting and misses copy-paste with renamed variables.
 * This rule compares behaviour, not form:
 *
 *   1. `@nocowboy/indexing` parses each file with tree-sitter and returns a
 *      pre-order token stream (node type + source line).
 *   2. Identifiers and literals collapse to placeholders; comments are dropped;
 *      every structural token (operators, keywords, punctuation) is kept, so a
 *      renamed copy is identical while a different expression is not.
 *   3. Every window of `threshold` tokens is hashed with a rolling polynomial
 *      hash. Matching windows are compared token by token and extended as far as
 *      they agree, so a window match becomes the maximal duplicated block.
 *   4. Overlapping windows of the same block collapse into one cluster (one
 *      reported pair); the report carries both `file:line` anchors, the token
 *      count and the line span.
 *
 * Files are discovered through the existing source walker and can be excluded
 * by glob (`generated`, `fixtures`, `dist`, …). The detector is deterministic:
 * the same tree yields the same pairs in the same order.
 */

import { join } from "node:path"
import { parseTokensForFile, type AstToken } from "@nocowboy/indexing"
import { createFinding, type AuditFinding } from "../finding"
import type { AuditRule } from "../registry"
import { listSourceFiles } from "../../knowledge-graph/importer"

/** Registry entry for this detector. Appended to `CORE_RULES`. */
export const DUPLICATION_RULE = {
  language: "typescript",
  id: "duplication/normalized-ast",
  version: "1.0.0",
  scope: "{packages/opencode,packages/core,packages/llm}/src/**/*.ts",
  detector: "deterministic",
  autofixable: false,
} as const satisfies AuditRule

/** Default window size, in normalized AST tokens. */
export const DEFAULT_TOKEN_THRESHOLD = 100

/** Identifier placeholder substituted for every identifier node. */
export const IDENTIFIER_PLACEHOLDER = "$identifier"

/** Literal placeholder substituted for every literal leaf node. */
export const LITERAL_PLACEHOLDER = "$literal"

/**
 * Paths excluded by default. `fixtures` and `generated` code is duplicated by
 * design; declarations are machine-produced. `.nocowboy` holds harness state —
 * most notably `.nocowboy/worktrees/<id>`, a full checkout of the repository per
 * in-flight task — and must never be scanned: on a trunk with several worktrees
 * the walk multiplies every source file, and the tree-sitter WASM parser aborts
 * before the scan finishes. Callers that want a different scope pass `exclude`
 * and replace this list entirely.
 */
export const DEFAULT_EXCLUDE_PATTERNS: readonly string[] = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/coverage/**",
  "**/.nocowboy/**",
  "**/fixtures/**",
  "**/fixture/**",
  "**/__fixtures__/**",
  "**/generated/**",
  "**/*.generated.*",
  "**/*.gen.*",
  "**/*.d.ts",
]

/** Extensions handed to the AST tokenizer and the rule's language. */
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"] as const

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
      ? IDENTIFIER_PLACEHOLDER
      : isLiteralToken(token)
        ? LITERAL_PLACEHOLDER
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

export interface DuplicateOccurrence {
  /** Repository-relative path, forward slashes. */
  path: string
  /** 1-based first line of the matched block. */
  line: number
  /** 1-based last line of the matched block. */
  endLine: number
  /** Matched block size in normalized tokens. */
  tokens: number
}

export interface DuplicatePair {
  /** First occurrence (lexicographically earlier path, then line). */
  a: DuplicateOccurrence
  /** Second occurrence, always a different or later location than `a`. */
  b: DuplicateOccurrence
  /** Matched block size in normalized tokens (never below the threshold). */
  tokens: number
  /** Line span of the larger occurrence. */
  lines: number
}

export interface DuplicationOptions {
  /** Repository root. Paths in the result are relative to it. */
  root: string
  /** Window size in normalized tokens. Defaults to `DEFAULT_TOKEN_THRESHOLD`. */
  threshold?: number
  /** Override file discovery (used by tests). Paths are root-relative. */
  files?: readonly string[]
  /**
   * Exclude globs. Omitted uses `DEFAULT_EXCLUDE_PATTERNS`; pass `[]` to scan
   * everything the tokenizer can read.
   */
  exclude?: readonly string[]
}

export interface DuplicationReport {
  pairs: DuplicatePair[]
  /** One contract finding per reported pair. */
  findings: AuditFinding[]
  /** Files that produced a token stream and were scanned. */
  scannedFiles: number
  /** Source files skipped by an exclude pattern. */
  excludedFiles: number
  /** Normalized tokens hashed during the run. */
  tokens: number
}

export class DuplicationRuleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "DuplicationRuleError"
  }
}

interface Occurrence {
  stream: number
  start: number
}

interface TokenStream {
  path: string
  types: number[]
  lines: number[]
  endLines: number[]
}

interface Candidate {
  aStream: number
  aStart: number
  bStream: number
  bStart: number
}

const HASH_BASE = 0x01000193

function windowHash(types: readonly number[], start: number, threshold: number): number {
  let hash = 0
  for (let offset = 0; offset < threshold; offset++) {
    hash = (Math.imul(hash, HASH_BASE) + types[start + offset]!) >>> 0
  }
  return hash
}

function rollHash(hash: number, outgoing: number, incoming: number, power: number): number {
  const withoutOutgoing = (hash - Math.imul(outgoing, power)) >>> 0
  return (Math.imul(withoutOutgoing, HASH_BASE) + incoming) >>> 0
}

/**
 * Collapse raw window matches into maximal duplicated blocks.
 *
 * Candidates arrive sorted by `(aStream, aStart, bStream, bStart)`. A block is
 * discovered at its earliest start and extended to its full length; every later
 * window of the same block is contained in it and therefore skipped. Matches
 * with a different alignment are kept: they describe a genuinely different
 * duplicated region (e.g. periodic code), not a measurement artefact.
 */
function clusterMatches(
  candidates: readonly Candidate[],
  streams: readonly TokenStream[],
  threshold: number,
): DuplicatePair[] {
  const pairs: DuplicatePair[] = []
  const accepted = new Map<string, Array<{ aStart: number; bStart: number; tokens: number }>>()

  for (const candidate of candidates) {
    const a = streams[candidate.aStream]!
    const b = streams[candidate.bStream]!
    const limit = Math.min(a.types.length - candidate.aStart, b.types.length - candidate.bStart)
    let length = 0
    while (
      length < limit &&
      a.types[candidate.aStart + length] === b.types[candidate.bStart + length]
    ) {
      length++
    }
    if (length < threshold) continue

    const key = `${candidate.aStream}:${candidate.bStream}`
    const ranges = accepted.get(key) ?? []
    const contained = ranges.some(
      (range) =>
        candidate.aStart >= range.aStart &&
        candidate.aStart + length <= range.aStart + range.tokens &&
        candidate.bStart >= range.bStart &&
        candidate.bStart + length <= range.bStart + range.tokens,
    )
    if (contained) continue
    ranges.push({ aStart: candidate.aStart, bStart: candidate.bStart, tokens: length })
    accepted.set(key, ranges)

    const aEndLine = a.endLines[candidate.aStart + length - 1]!
    const bEndLine = b.endLines[candidate.bStart + length - 1]!
    pairs.push({
      a: { path: a.path, line: a.lines[candidate.aStart]!, endLine: aEndLine, tokens: length },
      b: { path: b.path, line: b.lines[candidate.bStart]!, endLine: bEndLine, tokens: length },
      tokens: length,
      lines: Math.max(aEndLine - a.lines[candidate.aStart]! + 1, bEndLine - b.lines[candidate.bStart]! + 1),
    })
  }

  return pairs
}

function toFinding(pair: DuplicatePair, threshold: number): AuditFinding {
  return createFinding({
    language: DUPLICATION_RULE.language,
    ruleId: DUPLICATION_RULE.id,
    ruleVersion: DUPLICATION_RULE.version,
    severity: "warning",
    confidence: "confirmed",
    detector: DUPLICATION_RULE.detector,
    path: pair.a.path,
    line: pair.a.line,
    symbol: `${pair.b.path}:${pair.b.line}:${pair.tokens}`,
    evidence: [
      `${pair.a.path}:${pair.a.line}-${pair.a.endLine} (${pair.tokens} tokens)`,
      `${pair.b.path}:${pair.b.line}-${pair.b.endLine} (${pair.tokens} tokens)`,
    ],
    repro: `run the normalized-AST duplication rule with threshold=${threshold} tokens over the repository root`,
    message: `Duplicate block: ${pair.a.path}:${pair.a.line} matches ${pair.b.path}:${pair.b.line} (${pair.tokens} tokens, ${pair.lines} lines)`,
  })
}

function assertThreshold(threshold: number): void {
  if (!Number.isInteger(threshold) || threshold < 2) {
    throw new DuplicationRuleError(`duplication threshold must be an integer >= 2, received ${threshold}`)
  }
}

/**
 * Scan a repository for duplicated normalized AST blocks.
 *
 * Deterministic: files are walked in sorted order, windows are hashed in source
 * order and candidates are clustered by ascending location, so the same tree
 * always yields the same pairs.
 */
export async function detectDuplication(options: DuplicationOptions): Promise<DuplicationReport> {
  const threshold = options.threshold ?? DEFAULT_TOKEN_THRESHOLD
  assertThreshold(threshold)
  const patterns = options.exclude ?? DEFAULT_EXCLUDE_PATTERNS
  const discovered = options.files ?? listSourceFiles(options.root)
  const typeIds = new Map<string, number>()
  const intern = (type: string): number => {
    const existing = typeIds.get(type)
    if (existing !== undefined) return existing
    const id = typeIds.size
    typeIds.set(type, id)
    return id
  }

  const streams: TokenStream[] = []
  let excludedFiles = 0
  let tokens = 0

  for (const file of discovered) {
    if (!SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension))) continue
    if (isExcludedPath(file, patterns)) {
      excludedFiles++
      continue
    }
    const raw = await parseTokensForFile(join(options.root, file))
    if (raw.length === 0) continue
    const normalized = normalizeAstTokens(raw)
    if (normalized.length < threshold) continue
    streams.push({
      path: file.replace(/\\/g, "/"),
      types: normalized.map((token) => intern(token.type)),
      lines: normalized.map((token) => token.line),
      endLines: normalized.map((token) => token.endLine),
    })
    tokens += normalized.length
  }

  const buckets = new Map<number, Occurrence[]>()
  for (let streamIndex = 0; streamIndex < streams.length; streamIndex++) {
    const types = streams[streamIndex]!.types
    if (types.length < threshold) continue
    let hash = windowHash(types, 0, threshold)
    let power = 1
    for (let index = 1; index < threshold; index++) power = Math.imul(power, HASH_BASE) >>> 0
    for (let start = 0; start + threshold <= types.length; start++) {
      if (start > 0) {
        hash = rollHash(hash, types[start - 1]!, types[start + threshold - 1]!, power)
      }
      const bucket = buckets.get(hash)
      if (bucket) bucket.push({ stream: streamIndex, start })
      else buckets.set(hash, [{ stream: streamIndex, start }])
    }
  }

  const candidates: Candidate[] = []
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue
    for (let index = 0; index < bucket.length; index++) {
      const a = bucket[index]!
      // Consecutive windows of the same block overlap; only the first window of
      // a run is a cluster anchor. This keeps bucket work proportional to the
      // number of copies instead of the square of the window count.
      const previous = index > 0 ? bucket[index - 1]! : undefined
      if (previous && previous.stream === a.stream && a.start - previous.start < threshold) continue
      let next = index + 1
      while (next < bucket.length) {
        const b = bucket[next]!
        if (b.stream !== a.stream || b.start - a.start >= threshold) {
          candidates.push({ aStream: a.stream, aStart: a.start, bStream: b.stream, bStart: b.start })
          break
        }
        next++
      }
    }
  }

  candidates.sort(
    (left, right) =>
      left.aStream - right.aStream ||
      left.aStart - right.aStart ||
      left.bStream - right.bStream ||
      left.bStart - right.bStart,
  )

  const pairs = clusterMatches(candidates, streams, threshold)
  return {
    pairs,
    findings: pairs.map((pair) => toFinding(pair, threshold)),
    scannedFiles: streams.length,
    excludedFiles,
    tokens,
  }
}
